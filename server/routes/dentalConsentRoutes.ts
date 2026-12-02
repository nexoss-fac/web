import express, { type Express, type RequestHandler, type Request, type Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import type { getNeonSql } from '../db.ts';
import type { TenantAuthenticatedRequest, TenantStorageContext } from '../multiempresa/companyAccess.ts';
import { isDentalWorkspace } from '../../src/domain/dentalCatalog.ts';
import { validateConsentMetadata } from '../../src/domain/dentalConsent.ts';
import { sniffDentalStudyFile } from './dentalStudyFiles.ts';
import { readProfessionalProfile, validateProfessionalProfile } from './professionalProfile.ts';
import { DENTAL_STUDY_MAX_BYTES } from '../../src/domain/dentalStudies.ts';

type Sql = NonNullable<ReturnType<typeof getNeonSql>>;
const path = '/api/health/patients/:patientId/dental-consents';
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function initializeDentalConsentSchema(sql: Sql) {
  await sql`CREATE TABLE IF NOT EXISTS health_dental_consents (
    id UUID PRIMARY KEY, company_id VARCHAR(64) NOT NULL,
    patient_id VARCHAR(64) NOT NULL REFERENCES health_patients(id) ON DELETE RESTRICT,
    consultation_id VARCHAR(64) REFERENCES health_consultations(id) ON DELETE RESTRICT,
    consent_type VARCHAR(24) NOT NULL CHECK (consent_type IN ('resin','simple','complex')),
    procedure VARCHAR(180) NOT NULL, template_version VARCHAR(60) NOT NULL, signed_date DATE NOT NULL,
    author_uid VARCHAR(128) NOT NULL, author_profile JSONB NOT NULL, stored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    file_bytes BYTEA NOT NULL, checksum CHAR(64) NOT NULL, size_bytes INTEGER NOT NULL,
    CHECK (size_bytes BETWEEN 1 AND 6291456 AND octet_length(file_bytes) = size_bytes),
    UNIQUE (company_id, patient_id, checksum)
  )`;
  await sql`CREATE INDEX IF NOT EXISTS health_dental_consent_lookup ON health_dental_consents (company_id, patient_id, signed_date DESC, stored_at DESC)`;
}
export function registerDentalConsentRoutes(app: Express, deps: { getNeonSql: typeof getNeonSql; initDatabaseSchema: () => Promise<void> }) {
  const guard: RequestHandler = (req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    const t = (req as TenantAuthenticatedRequest).tenant;
    if (!t?.uid || !idPattern.test(t.companyId) || !isDentalWorkspace(t.industryTemplate,t.healthSpecialty) ||
      !['owner','admin','doctor'].includes(t.role) || (req.method === 'POST' && t.role !== 'doctor')) {
      res.status(403).json({error:'No tienes acceso a esta operación de consentimientos.'}); return;
    }
    if (!idPattern.test(req.params.patientId || '')) { res.status(400).json({error:'Expediente no válido.'}); return; }
    next();
  };
  const handle = (fn: (req:Request,res:Response,sql:Sql,tenant:TenantStorageContext)=>Promise<void>): RequestHandler => async (req,res)=>{
    const t = (req as TenantAuthenticatedRequest).tenant!;
    try {
      const sql=deps.getNeonSql();
      if (!sql) { res.status(503).json({error:'Expediente no disponible.'}); return; }
      await deps.initDatabaseSchema();
      await fn(req,res,sql,t);
    } catch { if (!res.headersSent) res.status(503).json({error:'No se pudo procesar el consentimiento.'}); }
  };
  app.get(path, guard, handle(async (req,res,sql,t)=>{
    const patientId=req.params.patientId;
    const before=req.query.before;
    let cursor: string | null=null;
    if (before!==undefined) {
      if (typeof before!=='string'||!/^\d{1,3}$/.test(before)) { res.status(400).json({error:'Página no válida.'}); return; }
      cursor=before;
    }
    const [patient]=await sql`SELECT id FROM health_patients WHERE id=${patientId}`;
    if (!patient) {res.status(404).json({error:'Expediente no encontrado.'}); return;}
    const offset=Number(cursor||0);
    const rows=await sql`SELECT id,consent_type AS type,procedure,template_version AS version,signed_date::text AS "signedDate",stored_at AS "storedAt",consultation_id AS "consultationId",author_profile ->> 'fullName' AS author
      FROM health_dental_consents WHERE patient_id=${patientId} AND company_id=${t.companyId}
      ORDER BY signed_date DESC,stored_at DESC,id DESC LIMIT 41 OFFSET ${offset}`;
    res.json({items:rows.slice(0,40),nextOffset:rows.length>40&&offset<920?offset+40:null});
  }));
  const raw=express.raw({type:'application/octet-stream',limit:DENTAL_STUDY_MAX_BYTES,inflate:false});
  const receive:RequestHandler=(req,res,next)=>{
    if (!req.is('application/octet-stream')) {res.status(415).json({error:'Adjunta el original en PDF.'}); return;}
    raw(req,res,(error?: any)=>{
      if (error) {res.status(error.status===413?413:400).json({error:'No se pudo leer el archivo (máximo 6 MB).'}); return;}
      next();
    });
  };
  app.post(path,guard,receive,handle(async(req,res,sql,t)=>{
    const meta=validateConsentMetadata({type:req.get('x-consent-type'),procedure:req.get('x-consent-procedure'),signedDate:req.get('x-consent-date'),version:req.get('x-consent-version'),consultationId:req.get('x-consent-visit')});
    if (!meta) {res.status(400).json({error:'Completa tipo, procedimiento, fecha y versión; revisa la consulta vinculada.'}); return;}
    if (!Buffer.isBuffer(req.body)||sniffDentalStudyFile(req.body)!=='application/pdf') {res.status(415).json({error:'Solo se admite el original firmado en PDF.'}); return;}
    const issuer=validateProfessionalProfile(await readProfessionalProfile(sql,t));
    if (!issuer.ok) {res.status(409).json({error:'Completa tu perfil profesional antes de anexar el consentimiento.'}); return;}
    const [patient]=await sql`SELECT p.id FROM health_patients p WHERE p.id=${req.params.patientId}
      AND (${meta.consultationId}::varchar IS NULL OR EXISTS(SELECT 1 FROM health_consultations v WHERE v.id=${meta.consultationId} AND v.patient_id=p.id))`;
    if (!patient) {res.status(404).json({error:'No se encontró el expediente o la consulta no pertenece a este paciente.'});return;}
    const id=randomUUID();
    const checksum=createHash('sha256').update(req.body).digest('hex');
    const [saved]=await sql`INSERT INTO health_dental_consents
      (id,company_id,patient_id,consultation_id,consent_type,procedure,template_version,signed_date,author_uid,author_profile,file_bytes,checksum,size_bytes)
      VALUES (${id}::uuid,${t.companyId},${req.params.patientId},${meta.consultationId},${meta.type},${meta.procedure},${meta.version},${meta.signedDate}::date,${t.uid},${JSON.stringify(issuer.profile)}::jsonb,decode(${req.body.toString('base64')},'base64'),${checksum},${req.body.length})
      ON CONFLICT(company_id,patient_id,checksum) DO NOTHING RETURNING id`;
    if (!saved) {res.status(409).json({error:'Este mismo PDF ya está anexado al expediente.'});return;}
    res.status(201).json({id});
  }));
  app.get(path+'/:id/file',guard,handle(async(req,res,sql,t)=>{
    const id=req.params.id;
    if (!uuid.test(id)) {res.status(404).json({error:'Documento no encontrado.'});return;}
    const [row]=await sql`SELECT size_bytes,checksum,CASE WHEN ${req.method==='HEAD'} THEN NULL ELSE encode(file_bytes,'base64') END AS contents
      FROM health_dental_consents WHERE company_id=${t.companyId} AND patient_id=${req.params.patientId} AND id=${id}::uuid`;
    if (!row) {res.status(404).json({error:'Documento no encontrado.'});return;}
    const contents=req.method==='HEAD'?null:Buffer.from(row.contents||'','base64');
    if (contents&&(contents.length!==row.size_bytes||createHash('sha256').update(contents).digest('hex')!==row.checksum)) {
      res.status(503).json({error:'No se pudo verificar el original.'});return;
    }
    res.set({'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="consentimiento-${id.slice(0,8)}.pdf"`,
      'Content-Length':String(row.size_bytes),'Content-Security-Policy':"default-src 'none'; sandbox",'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'});
    res.end(contents||undefined);
  }));
}

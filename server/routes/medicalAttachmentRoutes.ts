import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { getNeonSql as resolveNeonSql } from '../db.ts';
import type { TenantAuthenticatedRequest, TenantStorageContext } from '../multiempresa/companyAccess.ts';
import { MEDICAL_ATTACHMENT_MAX_BYTES, medicalAttachmentLabels } from '../../src/domain/medicalAttachments.ts';
import { packMedicalAttachment, unpackMedicalAttachment } from './medicalAttachmentStorage.ts';
import {
  DENTAL_STUDY_PAGE_SIZE, dentalStudyMimes, type DentalStudyMetadata,
} from '../../src/domain/dentalStudies.ts';
import { sniffDentalStudyFile } from './dentalStudyFiles.ts';

type Sql = NonNullable<ReturnType<typeof resolveNeonSql>>;
type MedicalAttachmentDependencies = {
  getNeonSql: typeof resolveNeonSql;
  initDatabaseSchema: () => Promise<void>;
};

const clinicStaff = new Set(['owner', 'admin', 'doctor']);
const studyRoute = '/api/health/patients/:patientId/medical-attachments';
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const safeId = (value: unknown): value is string => typeof value === 'string' && idPattern.test(value);

export async function initializeMedicalAttachmentSchema(sql: Sql): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS health_medical_attachments (
    id UUID PRIMARY KEY,
    company_id VARCHAR(64) NOT NULL,
    patient_id VARCHAR(64) NOT NULL REFERENCES health_patients(id) ON DELETE RESTRICT,
    consultation_id VARCHAR(64) REFERENCES health_consultations(id) ON DELETE RESTRICT,
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('labResult','imaging','externalReport')),
    study_date DATE NOT NULL,
    label VARCHAR(120) NOT NULL,
    mime_type VARCHAR(32) NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','application/pdf')),
    size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 12582912),
    sha256 CHAR(64) NOT NULL,
    bytes BYTEA NOT NULL,
    stored_size INTEGER NOT NULL CHECK (stored_size BETWEEN 1 AND size_bytes),
    codec VARCHAR(8) NOT NULL CHECK (codec IN ('gzip','identity')),
    uploaded_by VARCHAR(128) NOT NULL,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (stored_size = octet_length(bytes)),
    CHECK ((codec = 'identity' AND size_bytes = stored_size) OR (codec = 'gzip' AND stored_size < size_bytes))
  )`;
  await sql`CREATE INDEX IF NOT EXISTS health_medical_attachments_patient_date_idx
    ON health_medical_attachments (company_id, patient_id, study_date DESC, uploaded_at DESC, id DESC)`;
}

function validStudyDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?:19|20)\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function readLabel(value: string | undefined): string | null {
  if (value === undefined) return '';
  if (value.length > 1_440) return null;
  try {
    const text = decodeURIComponent(value).normalize('NFC').trim();
    return text.length <= 120 && !/[\p{Cc}\p{Cf}]/u.test(text) ? text : null;
  } catch { return null; }
}

interface StudyRow {
  id: string;
  kind: keyof typeof medicalAttachmentLabels;
  study_date: string;
  label: string;
  consultation_id: string | null;
  mime_type: DentalStudyMetadata['mimeType'];
  size_bytes: number;
  stored_size: number;
  uploaded_at: string;
}

function metadata(row: StudyRow) {
  return {
    id: row.id, kind: row.kind, studyDate: row.study_date, label: row.label,
    consultationId: row.consultation_id, mimeType: row.mime_type, sizeBytes: row.size_bytes, storedSizeBytes: row.stored_size,
    uploadedAt: row.uploaded_at,
  };
}

export function registerMedicalAttachmentRoutes(app: Express, deps: MedicalAttachmentDependencies): void {
  // Must follow the application auth + tenant binding middleware. Always repeat the
  // strict workspace/role check here; generic readAny policies are insufficient.
  const requireClinicStaff: RequestHandler = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    if (!tenant?.uid || !safeId(tenant.companyId) || !clinicStaff.has(tenant.role)
      || tenant.industryTemplate !== 'health') {
      res.status(403).json({ error: 'Tu sesión no permite acceder a los archivos clínicos.' });
      return;
    }
    if (!safeId(req.params.patientId)) {
      res.status(400).json({ error: 'Expediente no válido.' });
      return;
    }
    next();
  };

  const withSql = (handler: (req: Request, res: Response, sql: Sql, tenant: TenantStorageContext) => Promise<void>): RequestHandler =>
    async (req, res) => {
      try {
        const sql = deps.getNeonSql();
        if (!sql) {
          res.status(503).json({ error: 'La base de datos clínica no está disponible.' });
          return;
        }
        await deps.initDatabaseSchema();
        await handler(req, res, sql, (req as TenantAuthenticatedRequest).tenant!);
      } catch {
        // Avoid including database errors or sensitive input in logs or response bodies.
        if (!res.headersSent) res.status(503).json({ error: 'No se pudieron procesar los estudios. Intenta de nuevo.' });
      }
    };

  app.get(studyRoute, requireClinicStaff, withSql(async (req, res, sql, tenant) => {
    const rawOffset = req.query.offset;
    const offset = rawOffset === undefined ? 0 : typeof rawOffset === 'string' && /^\d{1,5}$/.test(rawOffset) ? Number(rawOffset) : -1;
    if (offset < 0 || offset > 10_000) {
      res.status(400).json({ error: 'Página no válida.' });
      return;
    }
    const rows = await sql`
      SELECT s.id, s.kind, s.study_date::text AS study_date, s.label, s.consultation_id, s.mime_type,
        s.size_bytes, s.stored_size, s.uploaded_at
      FROM health_patients p
      LEFT JOIN LATERAL (
        SELECT id, kind, study_date, label, consultation_id, mime_type, size_bytes, stored_size, uploaded_at
        FROM health_medical_attachments
        WHERE company_id = ${tenant.companyId} AND patient_id = p.id
        ORDER BY study_date DESC, uploaded_at DESC, id DESC
        LIMIT ${DENTAL_STUDY_PAGE_SIZE + 1} OFFSET ${offset}
      ) s ON TRUE
      WHERE p.id = ${req.params.patientId}
      ORDER BY s.study_date DESC, s.uploaded_at DESC, s.id DESC
    ` as StudyRow[];
    if (rows.length === 0) {
      res.status(404).json({ error: 'No se encontró el expediente.' });
      return;
    }
    const studies = rows.filter(row => row.id !== null).slice(0, DENTAL_STUDY_PAGE_SIZE).map(metadata);
    res.json({ studies, nextOffset: rows.length > DENTAL_STUDY_PAGE_SIZE && offset < 10_000 ? offset + DENTAL_STUDY_PAGE_SIZE : null });
  }));

  const raw = express.raw({ type: 'application/octet-stream', limit: MEDICAL_ATTACHMENT_MAX_BYTES, inflate: false });
  const receiveFile: RequestHandler = (req, res, next) => {
    if (!req.is('application/octet-stream')) {
      res.status(415).json({ error: 'Carga el archivo original desde el expediente.' });
      return;
    }
    raw(req, res, (error?: { type?: string; status?: number }) => {
      if (!error) { next(); return; }
      if (error.type === 'entity.too.large' || error.status === 413) {
        res.status(413).json({ error: 'El archivo supera el límite de 12 MB.' });
      } else {
        res.status(400).json({ error: 'No se pudo leer el archivo.' });
      }
    });
  };

  app.post(studyRoute, requireClinicStaff, receiveFile, withSql(async (req, res, sql, tenant) => {
    const kind = req.get('x-nexoss-study-kind');
    const studyDate = req.get('x-nexoss-study-date');
    const label = readLabel(req.get('x-nexoss-study-label'));
    const consultationId = req.get('x-nexoss-visit-id') ?? null;
    if ((!kind || !Object.hasOwn(medicalAttachmentLabels,kind)) || !validStudyDate(studyDate)
      || label === null || (consultationId !== null && !safeId(consultationId))) {
      res.status(400).json({ error: 'Revisa el tipo, la fecha, el título y la consulta del estudio.' });
      return;
    }
    const bytes: unknown = req.body;
    const mime = sniffDentalStudyFile(bytes, MEDICAL_ATTACHMENT_MAX_BYTES);
    if (!Buffer.isBuffer(bytes) || !mime) {
      res.status(415).json({ error: 'Usa un archivo válido en PDF, JPG o PNG.' });
      return;
    }
    const id = randomUUID();
    const stored = await packMedicalAttachment(bytes);
    const rows = await sql`
      INSERT INTO health_medical_attachments
        (id, company_id, patient_id, consultation_id, kind, study_date, label, mime_type, size_bytes, stored_size, codec, sha256, bytes, uploaded_by)
      SELECT ${id}::uuid, ${tenant.companyId}, p.id, ${consultationId}::varchar, ${kind}, ${studyDate}::date,
        ${label || medicalAttachmentLabels[kind as keyof typeof medicalAttachmentLabels]}, ${mime}, ${bytes.length}, ${stored.bytes.length}, ${stored.codec}, ${stored.sha256}, decode(${stored.bytes.toString('base64')}, 'base64'),
        ${tenant.platformUserId || tenant.uid}
      FROM health_patients p
      WHERE p.id = ${req.params.patientId}
        AND (${consultationId}::varchar IS NULL OR EXISTS (
          SELECT 1 FROM health_consultations c WHERE c.id = ${consultationId} AND c.patient_id = p.id
        ))
      RETURNING id, kind, study_date::text AS study_date, label, consultation_id, mime_type, size_bytes, stored_size, uploaded_at
    ` as StudyRow[];
    if (!rows[0]) {
      res.status(404).json({ error: 'No se encontró el expediente o la consulta no pertenece a ese paciente.' });
      return;
    }
    res.status(201).json({ study: metadata(rows[0]) });
  }));

  app.get(studyRoute + '/:studyId/file', requireClinicStaff, withSql(async (req, res, sql, tenant) => {
    const { patientId, studyId } = req.params;
    if (!/^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/.test(studyId)) {
      res.status(404).json({ error: 'Estudio no encontrado.' });
      return;
    }
    const rows = await sql`
      SELECT id, kind, study_date::text AS study_date, label, consultation_id, mime_type, size_bytes, stored_size, uploaded_at,
        sha256, codec, CASE WHEN ${req.method === 'HEAD'} THEN NULL ELSE encode(bytes, 'base64') END AS base64
      FROM health_medical_attachments
      WHERE company_id = ${tenant.companyId} AND patient_id = ${patientId} AND id = ${studyId}::uuid
      LIMIT 1
    ` as (StudyRow & { base64: string | null; sha256: string; codec: string })[];
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'Estudio no encontrado.' });
      return;
    }
    if (!Object.hasOwn(dentalStudyMimes, row.mime_type) || !validStudyDate(row.study_date)) {
      res.status(503).json({ error: 'El formato guardado no está disponible.' });
      return;
    }
    let content: Buffer | null = null;
    if (req.method !== 'HEAD') {
      try { content = await unpackMedicalAttachment(Buffer.from(row.base64 || '', 'base64'), row.codec, row.size_bytes, row.sha256); }
      catch { res.status(503).json({ error: 'No se pudo verificar el archivo original.' }); return; }
    }
    res.set({
      'Content-Type': row.mime_type,
      'Content-Disposition': `attachment; filename="examen-${row.study_date}-${row.id.slice(0,8)}.${dentalStudyMimes[row.mime_type]}"`,
      'Content-Length': String(row.size_bytes),
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(content || undefined);
  }));
}

import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import type { getNeonSql as resolveNeonSql } from '../db.ts';
import type { TenantAuthenticatedRequest, TenantStorageContext } from '../multiempresa/companyAccess.ts';
import { isDentalWorkspace } from '../../src/domain/dentalCatalog.ts';
import {
  DENTAL_STUDY_MAX_BYTES, DENTAL_STUDY_PAGE_SIZE, dentalStudyFilename, dentalStudyKindLabels,
  dentalStudyMimes, type DentalStudyKind, type DentalStudyMetadata,
} from '../../src/domain/dentalStudies.ts';
import { MAX_DENTAL_RADIOGRAPH_REVISION, parseDentalRadiographReview } from '../../src/domain/dentalRadiographReview.ts';
import { appendDentalRadiographReview, initializeDentalRadiographReview, readDentalRadiographReview } from './dentalRadiographReview.ts';
import { readProfessionalProfile, validateProfessionalProfile } from './professionalProfile.ts';
import { sniffDentalStudyFile } from './dentalStudyFiles.ts';

type Sql = NonNullable<ReturnType<typeof resolveNeonSql>>;
type DentalStudyDependencies = {
  getNeonSql: typeof resolveNeonSql;
  initDatabaseSchema: () => Promise<void>;
};

const dentalStaff = new Set(['owner', 'admin', 'doctor']);
const studyRoute = '/api/health/patients/:patientId/dental-studies';
const studyIdPattern = /^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/;
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const safeId = (value: unknown): value is string => typeof value === 'string' && idPattern.test(value);

export async function initializeDentalStudySchema(sql: Sql): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS health_dental_studies (
    id UUID PRIMARY KEY,
    company_id VARCHAR(64) NOT NULL,
    patient_id VARCHAR(64) NOT NULL REFERENCES health_patients(id) ON DELETE RESTRICT,
    consultation_id VARCHAR(64) REFERENCES health_consultations(id) ON DELETE RESTRICT,
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('photograph','radiograph')),
    study_date DATE NOT NULL,
    label VARCHAR(120) NOT NULL,
    mime_type VARCHAR(32) NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','application/pdf')),
    size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 6291456),
    sha256 CHAR(64) NOT NULL,
    bytes BYTEA NOT NULL,
    uploaded_by VARCHAR(128) NOT NULL,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (size_bytes = octet_length(bytes)),
    CHECK (kind <> 'photograph' OR mime_type IN ('image/jpeg','image/png'))
  )`;
  await sql`CREATE INDEX IF NOT EXISTS health_dental_studies_patient_date_idx
    ON health_dental_studies (company_id, patient_id, study_date DESC, uploaded_at DESC, id DESC)`;
  await initializeDentalRadiographReview(sql);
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
  kind: DentalStudyKind;
  study_date: string;
  label: string;
  consultation_id: string | null;
  mime_type: DentalStudyMetadata['mimeType'];
  size_bytes: number;
  uploaded_at: string;
}

function metadata(row: StudyRow): DentalStudyMetadata {
  return {
    id: row.id, kind: row.kind, studyDate: row.study_date, label: row.label,
    consultationId: row.consultation_id, mimeType: row.mime_type, sizeBytes: row.size_bytes,
    uploadedAt: row.uploaded_at,
  };
}

export function registerDentalStudyRoutes(app: Express, deps: DentalStudyDependencies): void {
  // Must follow the application auth + tenant binding middleware. Always repeat the
  // strict workspace/role check here; generic readAny policies are insufficient.
  const requireDentalStaff: RequestHandler = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    if (!tenant?.uid || !safeId(tenant.companyId) || !dentalStaff.has(tenant.role)
      || !isDentalWorkspace(tenant.industryTemplate, tenant.healthSpecialty)) {
      res.status(403).json({ error: 'Tu sesión no permite acceder a estudios odontológicos.' });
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

  const requireRadiographReviewer: RequestHandler = (req, res, next) => {
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    if (tenant?.role !== 'doctor') {
      res.status(403).json({ error: 'Solo el profesional clínico puede consultar o guardar esta revisión.' });
      return;
    }
    if (!studyIdPattern.test(req.params.studyId)) {
      res.status(404).json({ error: 'Radiografía no encontrada.' });
      return;
    }
    next();
  };
  const reviewRoute = studyRoute + '/:studyId/review';
  app.get(reviewRoute, requireDentalStaff, requireRadiographReviewer, withSql(async (req, res, sql, t) => {
    const rawRevision = req.query.revision;
    const revision = rawRevision === undefined ? null
      : typeof rawRevision === 'string' && /^[1-9][0-9]{0,9}$/.test(rawRevision) ? Number(rawRevision) : Infinity;
    if (revision !== null && revision > MAX_DENTAL_RADIOGRAPH_REVISION) {
      res.status(400).json({ error: 'Versión no válida.' });
      return;
    }
    const scope = { companyId: t.companyId, patientId: req.params.patientId, studyId: req.params.studyId };
    const review = await readDentalRadiographReview(sql, scope, revision);
    if (!review) { res.status(404).json({ error: 'Radiografía o versión no encontrada.' }); return; }
    res.json(review);
  }));
  app.post(reviewRoute, requireDentalStaff, requireRadiographReviewer, withSql(async (req, res, sql, t) => {
    const submitted = parseDentalRadiographReview(req.body);
    if (!submitted) {
      res.status(400).json({ error: 'Revisa la calidad, los hallazgos y el próximo paso. Si la imagen no es evaluable, indica la limitación sin añadir un diagnóstico.' });
      return;
    }
    const verified = validateProfessionalProfile(await readProfessionalProfile(sql, t));
    if (!verified.ok) {
      res.status(409).json({ code: 'PROFESSIONAL_PROFILE_REQUIRED', error: 'Completa tu perfil profesional antes de guardar la revisión radiográfica.' });
      return;
    }
    const scope = { companyId: t.companyId, patientId: req.params.patientId, studyId: req.params.studyId };
    const record = await appendDentalRadiographReview(sql, scope, submitted.revision, submitted.assessment, { uid: t.uid, name: verified.profile.fullName });
    if (!record) {
      if (!await readDentalRadiographReview(sql, scope, null)) {
        res.status(404).json({ error: 'Radiografía no encontrada.' });
        return;
      }
      res.status(409).json({ code: 'RADIOGRAPH_REVIEW_CONFLICT', error: 'Ya existe una versión más reciente. No se sobrescribió la revisión.' });
      return;
    }
    res.status(201).json({ record });
  }));

  app.get(studyRoute, requireDentalStaff, withSql(async (req, res, sql, tenant) => {
    const rawOffset = req.query.offset;
    const offset = rawOffset === undefined ? 0 : typeof rawOffset === 'string' && /^\d{1,5}$/.test(rawOffset) ? Number(rawOffset) : -1;
    if (offset < 0 || offset > 10_000) {
      res.status(400).json({ error: 'Página no válida.' });
      return;
    }
    const rows = await sql`
      SELECT s.id, s.kind, s.study_date::text AS study_date, s.label, s.consultation_id, s.mime_type,
        s.size_bytes, s.uploaded_at
      FROM health_patients p
      LEFT JOIN LATERAL (
        SELECT id, kind, study_date, label, consultation_id, mime_type, size_bytes, uploaded_at
        FROM health_dental_studies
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

  const raw = express.raw({ type: 'application/octet-stream', limit: DENTAL_STUDY_MAX_BYTES, inflate: false });
  const receiveFile: RequestHandler = (req, res, next) => {
    if (!req.is('application/octet-stream')) {
      res.status(415).json({ error: 'Carga el archivo original desde el expediente.' });
      return;
    }
    raw(req, res, (error?: { type?: string; status?: number }) => {
      if (!error) { next(); return; }
      if (error.type === 'entity.too.large' || error.status === 413) {
        res.status(413).json({ error: 'El archivo supera el límite de 6 MB.' });
      } else {
        res.status(400).json({ error: 'No se pudo leer el archivo.' });
      }
    });
  };

  app.post(studyRoute, requireDentalStaff, receiveFile, withSql(async (req, res, sql, tenant) => {
    const kind = req.get('x-nexoss-study-kind');
    const studyDate = req.get('x-nexoss-study-date');
    const label = readLabel(req.get('x-nexoss-study-label'));
    const consultationId = req.get('x-nexoss-visit-id') ?? null;
    if ((kind !== 'photograph' && kind !== 'radiograph') || !validStudyDate(studyDate)
      || label === null || (consultationId !== null && !safeId(consultationId))) {
      res.status(400).json({ error: 'Revisa el tipo, la fecha, el título y la consulta del estudio.' });
      return;
    }
    const bytes: unknown = req.body;
    const mime = sniffDentalStudyFile(bytes);
    if (!Buffer.isBuffer(bytes) || !mime || (kind === 'photograph' && mime === 'application/pdf')) {
      res.status(415).json({ error: kind === 'photograph'
        ? 'Usa una fotografía válida en JPG o PNG.'
        : 'Usa una radiografía válida en JPG, PNG o PDF.' });
      return;
    }
    const id = randomUUID();
    const checksum = createHash('sha256').update(bytes).digest('hex');
    const rows = await sql`
      INSERT INTO health_dental_studies
        (id, company_id, patient_id, consultation_id, kind, study_date, label, mime_type, size_bytes, sha256, bytes, uploaded_by)
      SELECT ${id}::uuid, ${tenant.companyId}, p.id, ${consultationId}::varchar, ${kind}, ${studyDate}::date,
        ${label || dentalStudyKindLabels[kind]}, ${mime}, ${bytes.length}, ${checksum}, decode(${bytes.toString('base64')}, 'base64'),
        ${tenant.platformUserId || tenant.uid}
      FROM health_patients p
      WHERE p.id = ${req.params.patientId}
        AND (${consultationId}::varchar IS NULL OR EXISTS (
          SELECT 1 FROM health_consultations c WHERE c.id = ${consultationId} AND c.patient_id = p.id
        ))
      RETURNING id, kind, study_date::text AS study_date, label, consultation_id, mime_type, size_bytes, uploaded_at
    ` as StudyRow[];
    if (!rows[0]) {
      res.status(404).json({ error: 'No se encontró el expediente o la consulta no pertenece a ese paciente.' });
      return;
    }
    res.status(201).json({ study: metadata(rows[0]) });
  }));

  app.get(studyRoute + '/:studyId/file', requireDentalStaff, withSql(async (req, res, sql, tenant) => {
    const { patientId, studyId } = req.params;
    if (!studyIdPattern.test(studyId)) {
      res.status(404).json({ error: 'Estudio no encontrado.' });
      return;
    }
    const rows = await sql`
      SELECT id, kind, study_date::text AS study_date, label, consultation_id, mime_type, size_bytes, uploaded_at,
        sha256, CASE WHEN ${req.method === 'HEAD'} THEN NULL ELSE encode(bytes, 'base64') END AS base64
      FROM health_dental_studies
      WHERE company_id = ${tenant.companyId} AND patient_id = ${patientId} AND id = ${studyId}::uuid
      LIMIT 1
    ` as (StudyRow & { base64: string | null; sha256: string })[];
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'Estudio no encontrado.' });
      return;
    }
    if (!Object.hasOwn(dentalStudyMimes, row.mime_type) || !validStudyDate(row.study_date)) {
      res.status(503).json({ error: 'El formato guardado no está disponible.' });
      return;
    }
    const content = req.method === 'HEAD' ? null : Buffer.from(row.base64 || '', 'base64');
    if (content && (content.length !== row.size_bytes || createHash('sha256').update(content).digest('hex') !== row.sha256)) {
      res.status(503).json({ error: 'No se pudo verificar el archivo original.' });
      return;
    }
    res.set({
      'Content-Type': row.mime_type,
      'Content-Disposition': `attachment; filename="${dentalStudyFilename(metadata(row))}"`,
      'Content-Length': String(row.size_bytes),
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(content || undefined);
  }));
}

import type { Express, Request, Response } from 'express';
import type { DentalChart, DentalChartResponse, DentalRevision } from '../../src/domain/dentalOdontogram.ts';
import { validateDentalChartSave } from '../../src/domain/dentalOdontogram.ts';
import { isDentalWorkspace } from '../../src/domain/dentalCatalog.ts';
import { getNeonSql, initDatabaseSchema } from '../db.ts';
import type { TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import type { DentalOdontogramSql } from './dentalOdontogramSchema.ts';
import { isClinicalProfessional } from './clinicalProfessionalAccess.ts';
import { readProfessionalProfile, validateProfessionalProfile } from './professionalProfile.ts';

type DentalScope = { companyId: string; patientId: string };
const historyPageSize = 25;

async function patientExists(sql: DentalOdontogramSql, patientId: string): Promise<boolean> {
  const rows = await sql`SELECT 1 FROM health_patients WHERE id = ${patientId}`;
  return rows.length > 0;
}

export async function readDentalOdontogram(
  sql: DentalOdontogramSql, scope: DentalScope, revision: number | null, before: number | null,
): Promise<Omit<DentalChartResponse, 'canEdit'> | 'missing-patient' | 'missing-revision'> {
  const { companyId, patientId } = scope;
  if (!(await patientExists(sql, patientId))) return 'missing-patient';
  const rows = await sql`WITH newest AS (
    SELECT COALESCE(MAX(revision), 0) AS revision FROM health_dental_odontogram_versions
    WHERE company_id = ${companyId} AND patient_id = ${patientId}
  ), recent AS (
    SELECT revision, author_name AS author, saved_at AS "savedAt"
    FROM health_dental_odontogram_versions WHERE company_id = ${companyId} AND patient_id = ${patientId}
      AND (${before}::integer IS NULL OR revision < ${before}::integer)
    ORDER BY revision DESC LIMIT ${historyPageSize + 1}
  )
  SELECT newest.revision AS "latestRevision", chosen.revision AS revision, chosen.chart,
    COALESCE((SELECT jsonb_agg(to_jsonb(recent) ORDER BY recent.revision DESC) FROM recent), '[]'::jsonb) AS history
  FROM newest LEFT JOIN health_dental_odontogram_versions chosen
    ON chosen.company_id = ${companyId} AND chosen.patient_id = ${patientId}
    AND chosen.revision = COALESCE(${revision}::integer, newest.revision)`;
  const row = rows[0];
  if (revision !== null && !row.revision) return 'missing-revision';
  const history = (row.history as DentalRevision[]).slice(0, historyPageSize);
  return {
    chart: row.chart ?? null, revision: row.revision ?? 0, latestRevision: row.latestRevision,
    history, nextBefore: row.history.length > historyPageSize ? history.at(-1)!.revision : null,
  };
}

export async function appendDentalOdontogram(
  sql: DentalOdontogramSql, scope: DentalScope, actor: { uid: string; name: string },
  expectedRevision: number, chart: DentalChart,
): Promise<DentalRevision | 'conflict' | 'missing-patient'> {
  const { companyId, patientId } = scope;
  if (!(await patientExists(sql, patientId))) return 'missing-patient';
  // Re-check patient in INSERT and use a unique version key so concurrent stale saves cannot overwrite clinically signed history.
  const rows = await sql`INSERT INTO health_dental_odontogram_versions
    (company_id, patient_id, revision, chart, author_user_id, author_name)
    SELECT ${companyId}, id, ${expectedRevision + 1}, ${JSON.stringify(chart)}::jsonb, ${actor.uid}, ${actor.name}
    FROM health_patients WHERE id = ${patientId} AND ${expectedRevision} = (
      SELECT COALESCE(MAX(revision), 0) FROM health_dental_odontogram_versions
      WHERE company_id = ${companyId} AND patient_id = ${patientId}
    )
    ON CONFLICT (company_id, patient_id, revision) DO NOTHING
    RETURNING revision, author_name AS author, saved_at::text AS "savedAt"`;
  return (rows[0] as DentalRevision | undefined) ?? 'conflict';
}


const canRead = (role: string) => ['owner', 'admin', 'doctor'].includes(role);
const validPatientId = (id: string | undefined): id is string => Boolean(id && /^[A-Za-z0-9_-]{1,64}$/.test(id));
function queryRevision(value: unknown): number | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value)) return undefined;
  const revision = Number(value);
  return revision <= 2147483647 ? revision : undefined;
}

export function registerDentalOdontogramRoutes(app: Express, dependencies = {
  getSql: getNeonSql, initialize: initDatabaseSchema,
}): void {
  const url = '/api/health/patients/:patientId/odontogram';
  const route = (handler: (req: Request, res: Response, sql: DentalOdontogramSql, scope: DentalScope, tenant: NonNullable<TenantAuthenticatedRequest['tenant']>) => Promise<unknown>) =>
    async (req: Request, res: Response) => {
      const tenant = (req as TenantAuthenticatedRequest).tenant;
      const patientId = req.params.patientId;
      res.set('Cache-Control', 'no-store');
      if (!tenant || !isDentalWorkspace(tenant.industryTemplate, tenant.healthSpecialty)
          || !canRead(tenant.role) || (req.method !== 'GET' && !isClinicalProfessional(tenant))) {
        return res.status(403).json({ error: 'No tienes autorización para esta operación del odontograma.' });
      }
      if (!validPatientId(patientId)) return res.status(400).json({ error: 'Identificador de paciente no válido.' });
      const sql = dependencies.getSql();
      if (!sql) return res.status(503).json({ error: 'El expediente no está disponible.' });
      try {
        await dependencies.initialize();
        return await handler(req, res, sql, { companyId: tenant.companyId, patientId }, tenant);
      } catch {
        return res.status(503).json({ error: 'No se pudo procesar el odontograma.' });
      }
    };
  app.get(url, route(async (req, res, sql, scope, tenant) => {
    const revision = queryRevision(req.query.revision);
    const before = queryRevision(req.query.before);
    if (revision === undefined || before === undefined) return res.status(400).json({ error: 'Versión no válida.' });
    const result = await readDentalOdontogram(sql, scope, revision, before);
    if (typeof result === 'string') return res.status(404).json({ error: 'No se encontró el expediente o la versión solicitada.' });
    return res.json({ ...result, canEdit: isClinicalProfessional(tenant) });
  }));
  app.post(url, route(async (req, res, sql, scope, tenant) => {
    const validated = validateDentalChartSave(req.body);
    if (!validated) return res.status(400).json({ error: 'Revisa las piezas, superficies y observaciones del odontograma.' });
    const professional = validateProfessionalProfile(await readProfessionalProfile(sql, tenant));
    if (!professional.ok) return res.status(409).json({ code: 'PROFESSIONAL_PROFILE_REQUIRED', error: 'Completa tu perfil profesional antes de guardar el odontograma.' });
    const result = await appendDentalOdontogram(sql, scope, { uid: tenant.uid, name: professional.profile.fullName }, validated.revision, validated.chart);
    if (result === 'missing-patient') return res.status(404).json({ error: 'No se encontró el expediente solicitado.' });
    if (result === 'conflict') return res.status(409).json({ code: 'CHART_REVISION_CONFLICT', error: 'Hay una versión más reciente. Revisa los cambios antes de guardar.' });
    return res.status(201).json({ ...result, chart: validated.chart });
  }));
}

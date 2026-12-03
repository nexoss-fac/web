import type { getNeonSql } from '../db.ts';
import type { DentalRadiographReview, DentalRadiographSnapshot, DentalRadiographReviewVersion } from '../../src/domain/dentalRadiographReview.ts';

type Sql = NonNullable<ReturnType<typeof getNeonSql>>;
type Scope = { companyId: string; patientId: string; studyId: string };
type Row = { record: DentalRadiographSnapshot | null; history: DentalRadiographReviewVersion[] };

export async function initializeDentalRadiographReview(sql: Sql) {
  await sql`CREATE TABLE IF NOT EXISTS health_dental_radiograph_reviews (
    company_id VARCHAR(64) NOT NULL,
    patient_id VARCHAR(64) NOT NULL,
    study_id UUID NOT NULL REFERENCES health_dental_studies(id) ON DELETE RESTRICT,
    revision INTEGER NOT NULL CHECK (revision > 0),
    assessment JSONB NOT NULL CHECK (jsonb_typeof(assessment) = 'object'),
    reviewer_id VARCHAR(128) NOT NULL,
    reviewer_name VARCHAR(180) NOT NULL,
    reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (company_id, patient_id, study_id, revision)
  )`;
}

export async function readDentalRadiographReview(sql: Sql, scope: Scope, revision: number | null): Promise<Row | null> {
  const { companyId, patientId, studyId } = scope;
  const [row] = await sql`
    WITH target AS (
      SELECT s.company_id,s.patient_id,s.id FROM health_dental_studies s
      WHERE s.company_id=${companyId} AND s.patient_id=${patientId} AND s.id=${studyId}::uuid AND s.kind='radiograph'
    )
    SELECT (
      SELECT jsonb_build_object('revision', r.revision, 'reviewedAt', r.reviewed_at, 'reviewer', r.reviewer_name, 'assessment', r.assessment)
      FROM health_dental_radiograph_reviews r
      WHERE (r.company_id,r.patient_id,r.study_id)=(t.company_id,t.patient_id,t.id)
        AND (${revision}::integer IS NULL OR r.revision=${revision}::integer)
      ORDER BY r.revision DESC LIMIT 1
    ) AS record, (
      SELECT coalesce(jsonb_agg(jsonb_build_object('revision', versions.revision, 'reviewedAt', versions.reviewed_at, 'reviewer', versions.reviewer_name) ORDER BY versions.revision DESC),'[]'::jsonb)
      FROM (
        SELECT r.revision,r.reviewed_at,r.reviewer_name FROM health_dental_radiograph_reviews r
        WHERE (r.company_id,r.patient_id,r.study_id)=(t.company_id,t.patient_id,t.id)
        ORDER BY r.revision DESC LIMIT 30
      ) versions
    ) AS history
    FROM target t
  ` as Row[];
  return row && (revision === null || row.record) ? row : null;
}

export async function appendDentalRadiographReview(
  sql: Sql, scope: Scope, expectedRevision: number, assessment: DentalRadiographReview, author: { uid: string; name: string },
): Promise<DentalRadiographSnapshot | null> {
  const { companyId, patientId, studyId } = scope;
  const [row] = await sql`
    INSERT INTO health_dental_radiograph_reviews (company_id,patient_id,study_id,revision,assessment,reviewer_id,reviewer_name)
    SELECT s.company_id,s.patient_id,s.id,${expectedRevision + 1},${JSON.stringify(assessment)}::jsonb,${author.uid},${author.name}
    FROM health_dental_studies s
    WHERE s.company_id=${companyId} AND s.patient_id=${patientId} AND s.id=${studyId}::uuid AND s.kind='radiograph'
      AND ${expectedRevision}=(SELECT coalesce(max(r.revision),0) FROM health_dental_radiograph_reviews r
        WHERE (r.company_id,r.patient_id,r.study_id)=(s.company_id,s.patient_id,s.id))
    ON CONFLICT (company_id,patient_id,study_id,revision) DO NOTHING
    RETURNING revision, reviewed_at AS "reviewedAt", reviewer_name AS reviewer, assessment
  ` as DentalRadiographSnapshot[];
  return row ?? null;
}

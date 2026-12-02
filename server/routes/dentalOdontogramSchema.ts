import type { NeonQueryFunction } from '@neondatabase/serverless';

export type DentalOdontogramSql = NeonQueryFunction<false, false>;

/** Run after creating health_patients, only for an authorized dental tenant database. */
export async function initDentalOdontogramSchema(sql: DentalOdontogramSql): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS health_dental_odontogram_versions (
    company_id VARCHAR(64) NOT NULL,
    patient_id VARCHAR(64) NOT NULL REFERENCES health_patients (id) ON DELETE RESTRICT,
    revision INTEGER NOT NULL CHECK (revision > 0),
    chart JSONB NOT NULL CHECK (jsonb_typeof(chart) = 'object'),
    author_user_id VARCHAR(128) NOT NULL,
    author_name VARCHAR(180) NOT NULL,
    saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (company_id, patient_id, revision)
  )`;
}

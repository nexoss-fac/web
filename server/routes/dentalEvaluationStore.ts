import type { getNeonSql } from '../db.ts';
import type { DentalEvaluationFields } from '../../src/domain/dentalEvaluation.ts';
type Sql=NonNullable<ReturnType<typeof getNeonSql>>;

export async function initializeDentalEvaluation(sql:Sql) {
  await sql`CREATE TABLE IF NOT EXISTS health_dental_evaluations (
    company_id varchar(64) NOT NULL,
    patient_id varchar(64) NOT NULL REFERENCES health_patients(id) ON DELETE RESTRICT,
    revision integer NOT NULL CHECK (revision > 0),
    fields jsonb NOT NULL CHECK (jsonb_typeof(fields)='object'),
    author_id varchar(128) NOT NULL, author_name varchar(180) NOT NULL,
    saved_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(company_id,patient_id,revision)
  )`;
}

export async function readDentalEvaluation(sql:Sql, company:string, patient:string, revision:number|null, before:number|null) {
  const [p] = await sql`SELECT id FROM health_patients WHERE id=${patient}`;
  if(!p)return null;
  const list=await sql`SELECT revision,saved_at,author_name FROM health_dental_evaluations
    WHERE company_id=${company} AND patient_id=${patient} AND (${before}::integer IS NULL OR revision<${before})
    ORDER BY revision DESC LIMIT 21`;
  const [record] = await sql`SELECT revision,fields,saved_at,author_name FROM health_dental_evaluations
    WHERE company_id=${company} AND patient_id=${patient} AND (${revision}::integer IS NULL OR revision=${revision})
    ORDER BY revision DESC LIMIT 1`;
  if (revision!==null && !record) return null;
  return {record:record??null,history:list.slice(0,20),nextBefore:list.length>20 ? list[19].revision : null};
}

export async function appendDentalEvaluation(sql:Sql, company:string, patient:string, revision:number, fields:DentalEvaluationFields, authorId:string, authorName:string) {
  const [saved]=await sql`
    INSERT INTO health_dental_evaluations (company_id,patient_id,revision,fields,author_id,author_name)
    SELECT ${company},p.id,${revision+1},${JSON.stringify(fields)}::jsonb,${authorId},${authorName}
    FROM health_patients p WHERE p.id=${patient}
      AND coalesce((SELECT max(revision) FROM health_dental_evaluations WHERE company_id=${company} AND patient_id=p.id),0)=${revision}
    ON CONFLICT (company_id,patient_id,revision) DO NOTHING RETURNING revision,fields,saved_at,author_name
  `;
  return saved ?? null;
}

import {randomUUID} from 'node:crypto';
import type { getNeonSql } from '../db.ts';
import { caracasDay, keepsDispatched, planCharge, type DentalPlan, type Dispatch, type PlanAuthor, type PlanVersion } from '../../src/domain/dentalPlan.ts';
type Sql=NonNullable<ReturnType<typeof getNeonSql>>;

export async function initializeDentalPlan(sql:Sql){
  await sql`CREATE TABLE IF NOT EXISTS health_dental_plan_versions (
    company_id varchar(64) NOT NULL, patient_id varchar(64) NOT NULL REFERENCES health_patients(id) ON DELETE RESTRICT,
    revision integer NOT NULL CHECK(revision > 0), plan jsonb NOT NULL, author jsonb NOT NULL,
    author_id varchar(128) NOT NULL, saved_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(company_id,patient_id,revision))`;
  await sql`CREATE TABLE IF NOT EXISTS health_dental_plan_dispatches (
    company_id varchar(64) NOT NULL, patient_id varchar(64) NOT NULL REFERENCES health_patients(id) ON DELETE RESTRICT,
    row_id uuid NOT NULL, charge_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(company_id,patient_id,row_id),
    FOREIGN KEY(company_id,charge_id) REFERENCES health_billing_charges(company_id,id) ON DELETE RESTRICT)`;
}
export async function readDentalPlan(sql:Sql,company:string,patient:string,revision:number|null=null,before:number|null=null){
  const [p]=await sql`SELECT id FROM health_patients WHERE id=${patient}`;
  if(!p)return null;
  const [record]=await sql`SELECT revision,plan,author,saved_at FROM health_dental_plan_versions
    WHERE company_id=${company} AND patient_id=${patient} AND (${revision}::integer IS NULL OR revision=${revision}) ORDER BY revision DESC LIMIT 1`;
  if(revision!==null&&!record)return null;
  const history=await sql`SELECT revision,saved_at,author->>'fullName' AS author_name FROM health_dental_plan_versions
    WHERE company_id=${company} AND patient_id=${patient} AND (${before}::integer IS NULL OR revision<${before}) ORDER BY revision DESC LIMIT 21`;
  const sent=await sql`SELECT row_id,charge_id,created_at FROM health_dental_plan_dispatches WHERE company_id=${company} AND patient_id=${patient} ORDER BY created_at,row_id`;
  return {record:(record??null) as PlanVersion|null, history:history.slice(0,20),nextBefore:history.length>20?history[19].revision:null,sent:sent as Dispatch[]};
}
export async function saveDentalPlan(sql:Sql,company:string,patient:string,revision:number,plan:DentalPlan,uid:string,author:PlanAuthor){
  const current=await readDentalPlan(sql,company,patient);
  if(!current||revision!==(current.record?.revision??0)||current.record&&!keepsDispatched(current.record.plan,plan,current.sent))return null;
  const [record]=await sql`INSERT INTO health_dental_plan_versions(company_id,patient_id,revision,plan,author_id,author)
    SELECT ${company},p.id,${revision+1},${JSON.stringify(plan)}::jsonb,${uid},${JSON.stringify(author)}::jsonb FROM health_patients p WHERE p.id=${patient}
      AND coalesce((SELECT max(revision) FROM health_dental_plan_versions WHERE company_id=${company} AND patient_id=p.id),0)=${revision}
    ON CONFLICT DO NOTHING RETURNING revision,plan,author,saved_at`;
  return record??null;
}
export async function dispatchDentalPlan(sql:Sql,company:string,patient:string,revision:number,ids:unknown,uid:string){
  const current=await readDentalPlan(sql,company,patient);
  if(!current?.record||current.record.revision!==revision)return null;
  const {plan}=current.record, quote=planCharge(plan,ids,current.sent,caracasDay());
  if(!quote)return null;
  const id=randomUUID();
  // Compete with edits on the same next revision; a concurrent writer cannot send a stale estimate.
  // INSERT into all three tables is one atomic statement; any dispatch uniqueness failure rolls back the account.
  const [sent]=await sql`WITH snapshot AS (
      INSERT INTO health_dental_plan_versions(company_id,patient_id,revision,plan,author_id,author)
      SELECT company_id,patient_id,revision+1,plan,author_id,author FROM health_dental_plan_versions
      WHERE company_id=${company} AND patient_id=${patient} AND revision=${revision}
        AND revision=(SELECT max(revision) FROM health_dental_plan_versions WHERE company_id=${company} AND patient_id=${patient})
      ON CONFLICT DO NOTHING RETURNING company_id,patient_id
    ), charge AS (
      INSERT INTO health_billing_charges(company_id,id,patient_id,author_id,lines,currency,total_cents)
      SELECT company_id,${id}::uuid,patient_id,${uid},${JSON.stringify(quote.lines)}::jsonb,${plan.currency},${quote.total} FROM snapshot
      RETURNING company_id,patient_id,id
    )
    INSERT INTO health_dental_plan_dispatches(company_id,patient_id,row_id,charge_id)
    SELECT company_id,patient_id,j.value::uuid,id FROM charge CROSS JOIN jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) j
    RETURNING charge_id`;
  return sent?.charge_id??null;
}

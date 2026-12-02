import type { getNeonSql } from '../db.ts';
import type { TenantStorageContext } from '../multiempresa/companyAccess.ts';
import { randomUUID } from 'node:crypto';
import { normalizeMedicationSearch, validateMedicationCatalogInput, type ClinicalMedication } from '../../src/domain/clinicalMedicationCatalog.ts';

type Sql=NonNullable<ReturnType<typeof getNeonSql>>;
const MAX=500;
type MedicationRow={id:string; name:string; active_ingredient:string;strength:string;presentation:string;reference:string};
const toClinical=(r:MedicationRow):ClinicalMedication=>({id:r.id,name:r.name,activeIngredient:r.active_ingredient,strength:r.strength,presentation:r.presentation,reference:r.reference});

export async function initializeClinicalMedicationCatalog(sql:Sql) {
 await sql`CREATE TABLE IF NOT EXISTS health_medication_catalog (
  id UUID PRIMARY KEY, company_id VARCHAR(64) NOT NULL,
  name VARCHAR(100) NOT NULL, active_ingredient VARCHAR(100) NOT NULL,
  strength VARCHAR(45) NOT NULL, presentation VARCHAR(75) NOT NULL, reference VARCHAR(180) NOT NULL,
  product_key TEXT NOT NULL, registered_by VARCHAR(128) NOT NULL,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), archived_at TIMESTAMPTZ, archived_by VARCHAR(128)
 )`;
 await sql`CREATE UNIQUE INDEX IF NOT EXISTS health_medication_catalog_active_key ON health_medication_catalog(company_id,product_key) WHERE archived_at IS NULL`;
}
export async function readClinicalMedicationCatalog(sql:Sql,companyId:string) {
 const rows=await sql`SELECT id,name,active_ingredient,strength,presentation,reference FROM health_medication_catalog
  WHERE company_id=${companyId} AND archived_at IS NULL ORDER BY active_ingredient,name,strength,presentation LIMIT ${MAX}` as MedicationRow[];
 return rows.map(toClinical);
}
export async function addClinicalMedication(sql:Sql,tenant:TenantStorageContext,body:unknown) {
 const row=validateMedicationCatalogInput(body);
 if(!row)return {status:400,error:'Completa nombre, principio activo, concentración, presentación y referencia válidos.'} as const;
 const key=JSON.stringify([row.name,row.activeIngredient,row.strength,row.presentation].map(normalizeMedicationSearch));
 const id=randomUUID();
 const inserted=await sql`INSERT INTO health_medication_catalog
 (id,company_id,name,active_ingredient,strength,presentation,reference,product_key,registered_by)
 SELECT ${id}::uuid,${tenant.companyId},${row.name},${row.activeIngredient},${row.strength},${row.presentation},${row.reference},${key},${tenant.uid}
 WHERE (SELECT count(*) FROM health_medication_catalog WHERE company_id=${tenant.companyId} AND archived_at IS NULL)<${MAX}
 ON CONFLICT(company_id,product_key) WHERE archived_at IS NULL DO NOTHING RETURNING id`;
 if(!inserted[0])return {status:409,error:'Ese medicamento ya está en el catálogo o se alcanzó el límite de entradas activas.'} as const;
 return {status:201,item:{id,...row}} as const;
}
export async function archiveClinicalMedication(sql:Sql,tenant:TenantStorageContext,id:string) {
 if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))return false;
 const rows=await sql`UPDATE health_medication_catalog SET archived_at=NOW(),archived_by=${tenant.uid}
 WHERE company_id=${tenant.companyId} AND id=${id}::uuid AND archived_at IS NULL RETURNING id`;
 return Boolean(rows[0]);
}

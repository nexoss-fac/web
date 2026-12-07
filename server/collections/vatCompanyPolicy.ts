import type { TenantStorageContext } from '../multiempresa/companyAccess.ts';

const FITGURT_COMPANY_ID='d20b38eb-6cea-4b5f-85f1-b89b084e3a44';
const companyIdPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Context=Pick<TenantStorageContext,'companyId'|'connectionString'|'industryTemplate'>|undefined;
type Env=Record<string,string|undefined>;

export function usesIsolatedVatStorage(context:Context) {
  return Boolean(context?.connectionString&&companyIdPattern.test(context.companyId));
}
export function vatIntakeEnabled(context:Context,env:Env=process.env) {
  if(!context||!usesIsolatedVatStorage(context)) return false;
  const id=context.companyId.toLowerCase();
  // Keep the existing pilot setting as a backwards-compatible opt-in.
  if(id===FITGURT_COMPANY_ID&&context.industryTemplate==='food_manufacturing'&&env.NEXOSS_FITGURT_VAT_RETENTIONS==='true') return true;
  return (env.NEXOSS_VAT_RETENTION_COMPANY_IDS||'').split(',').some(value=>{
    const candidate=value.trim();
    return companyIdPattern.test(candidate)&&candidate.toLowerCase()===id;
  });
}
export function normalizeVatAgentRif(value:unknown) {
  if(typeof value!=='string'||value.length>30||!/^[A-Z0-9 .-]+$/i.test(value.trim())) return '';
  const rif=value.trim().toUpperCase().replace(/[\s.-]/g,'');
  return /^[VEJGPC]\d{9}$/.test(rif)?rif:'';
}
export type VatAgentStatus='agent'|'not_agent'|'unconfirmed';
export function isVatAgentStatus(value:unknown):value is VatAgentStatus {
  return value==='agent'||value==='not_agent'||value==='unconfirmed';
}

export const VAT_AGENT_POLICY_SCHEMA=`CREATE TABLE IF NOT EXISTS nexoss_customer_vat_agent_policy (
  company_id uuid NOT NULL, rif text NOT NULL,
  status text NOT NULL CHECK (status IN ('agent','not_agent','unconfirmed')),
  recorded_by_uid text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, rif)
)`;

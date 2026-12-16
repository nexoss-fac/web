/** Opt-in for one verified tenant ID; no roll-out based on display names. */
export function unifiedReceptionEnabled(tenant: {companyId:string;industryTemplate:string}, configured = process.env.NEXOSS_UNIFIED_RECEPTION_COMPANY_ID) {
  return tenant.industryTemplate === 'health' && Boolean(configured?.trim()) && tenant.companyId === configured?.trim();
}

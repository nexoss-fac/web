/** Opt-in pilot per authorized company; an empty list is always off. */
export function purchasePaymentsEnabledForCompany(companyId: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!companyId || env.NEXOSS_PURCHASE_PAYMENTS_ENABLED !== 'true') return false;
  return (env.NEXOSS_PURCHASE_PAYMENTS_COMPANY_IDS || '').split(',').map(x=>x.trim()).filter(Boolean).includes(companyId);
}

// An opaque company ID identifies the store independently of the display name.
// The payments endpoint still authenticates the company and role on the server.
export const MAKD_CREDIT_COMPANY_ID = '2fcf8bfc-4bdb-4356-ad7b-2c6665f5542d';

export function hasMakdCreditWorkspace(companyId: string, industry: string): boolean {
  return companyId.trim().toLowerCase() === MAKD_CREDIT_COMPANY_ID && industry === 'footwear';
}

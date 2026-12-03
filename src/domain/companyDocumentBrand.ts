/** The logo is untrusted input; only file formats allowed by the company profile are accepted. */
export function normalizeCompanyDocumentLogo(value: unknown): string {
  if (typeof value !== 'string') return '';
  const source = value.trim();
  if (!source || source.length > 700_000) return '';
  if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(source)) return source;
  try {
    const url = new URL(source);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

export function companyDocumentLogoMarkup(logoUrl: unknown): string {
  const src = normalizeCompanyDocumentLogo(logoUrl);
  if (!src) return '';
  const safe = src.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || ''));
  return `<img class="company-document-logo" src="${safe}" alt="Logo de la empresa" referrerpolicy="no-referrer" style="display:block;max-width:100px;max-height:56px;width:auto;height:auto;object-fit:contain;margin:0 0 8px">`;
}

export type CompanyDocumentIdentity = { companyId: string; companyName: string; logoUrl: string; printAddress: string };
type IdentityEnvelope = { company?: { id?: unknown; legalName?: unknown; tradeName?: unknown; logoUrl?: unknown; address?: unknown; mainBranchAddress?: unknown } };

export function parseCompanyDocumentIdentity(value: unknown, expectedCompanyId: string): CompanyDocumentIdentity | null {
  if (!value || typeof value !== 'object' || !expectedCompanyId) return null;
  const profile = (value as IdentityEnvelope).company;
  if (!profile || profile.id !== expectedCompanyId) return null;
  const text = (v: unknown) => typeof v === 'string' ? v.trim() : '';
  return {
    companyId: expectedCompanyId,
    companyName: text(profile.tradeName) || text(profile.legalName),
    printAddress: text(profile.mainBranchAddress) || text(profile.address),
    logoUrl: normalizeCompanyDocumentLogo(profile.logoUrl),
  };
}

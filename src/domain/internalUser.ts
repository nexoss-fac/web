/** Identifiers for owner-provisioned staff. The transport address is reserved,
 * never used for mail or as evidence of ownership of a public domain. */
export const INTERNAL_UID_PREFIX = 'nx-internal-';
export const INTERNAL_EMAIL_SUFFIX = '.nexoss.invalid';

export function normalizeInternalNamespace(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 48);
}

export function normalizeInternalUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/\.com$/, '');
  return /^[a-z0-9][a-z0-9_-]{1,31}@[a-z0-9][a-z0-9-]{1,47}$/.test(normalized) ? normalized : null;
}

export function internalLoginAddress(value: unknown): string | null {
  const username = normalizeInternalUsername(value);
  return username ? username + INTERNAL_EMAIL_SUFFIX : null;
}

export function internalUsernameFromAddress(value: unknown): string | null {
  if (typeof value !== 'string' || !value.toLowerCase().endsWith(INTERNAL_EMAIL_SUFFIX)) return null;
  return normalizeInternalUsername(value.slice(0, -INTERNAL_EMAIL_SUFFIX.length));
}

export function isReservedInternalAddress(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase().endsWith(INTERNAL_EMAIL_SUFFIX);
}

export function isInternalUser(identity: { uid?: string; email?: string | null } | null | undefined): boolean {
  return Boolean(identity?.uid?.startsWith(INTERNAL_UID_PREFIX) && internalUsernameFromAddress(identity.email));
}

export function validInternalPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 12 && value.length <= 128 && value.trim().length >= 12;
}

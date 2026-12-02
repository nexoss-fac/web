export const DENTAL_CONSENT_TYPES = {
  resin: 'Restauración en resina',
  simple: 'Extracción o cirugía simple',
  complex: 'Cirugía de cordales o de mayor complejidad',
} as const;
export type DentalConsentType = keyof typeof DENTAL_CONSENT_TYPES;
export function isDentalConsentType(value: unknown): value is DentalConsentType {
  return typeof value === 'string' && Object.hasOwn(DENTAL_CONSENT_TYPES, value);
}
export function dentalConsentPath(patientId: string, id?: string) {
  const base = '/api/health/patients/' + encodeURIComponent(patientId) + '/dental-consents';
  return id ? base + '/' + encodeURIComponent(id) + '/file' : base;
}
export type DentalConsentItem = { id: string; type: DentalConsentType; procedure: string; signedDate: string; version: string; storedAt: string; author: string; consultationId: string | null };
export function validateConsentMetadata(headers: { type?: string; procedure?: string; signedDate?: string; version?: string; consultationId?: string }) {
  try {
    const date = headers.signedDate || '';
    const parsed = /^(?:19|20)\d{2}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00.000Z') : null;
    const procedure = decodeURIComponent(headers.procedure || '').trim().normalize('NFC');
    const version = decodeURIComponent(headers.version || '').trim().normalize('NFC');
    const bad = /[\p{Cc}\p{Cf}]/u;
    if (!isDentalConsentType(headers.type) || !procedure || procedure.length > 180 || bad.test(procedure)
      || !version || version.length > 60 || bad.test(version) || !parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== date
      || (headers.consultationId && !/^[a-zA-Z0-9_-]{1,64}$/.test(headers.consultationId))) return null;
    return { type: headers.type, procedure, signedDate: date, version, consultationId: headers.consultationId || null };
  } catch { return null; }
}

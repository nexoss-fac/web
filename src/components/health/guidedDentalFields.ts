export type DentalDictationField = { key: string; label: string; limit: number };
const limits: Record<string, number> = {
  reason: 2000, allergies: 2000, smokingHabits: 1000, internalNotes: 6000, bloodType: 12,
};
export function guidedDentalFields(kind: string, fields: Array<{key: string; label: string; wide?: boolean}>, clinicalHistory: ReadonlySet<string>): DentalDictationField[] {
  if (!['patient', 'clinicalHistory', 'consultation'].includes(kind)) return [];
  return fields.filter(field => field.wide && (kind === 'consultation' || clinicalHistory.has(field.key)))
    .map(({key,label}) => ({key,label,limit:limits[key] ?? 4000}));
}
export function appendClinicalDictation(existing: string, addition: string, limit: number): string | null {
  const transcript = addition.trim();
  if (!transcript || transcript.includes('\0')) return null;
  const merged = existing ? existing + '\n' + transcript : transcript;
  return merged.length <= limit ? merged : null;
}

export type DentalService = { id: string; name: string; durationMinutes: number | null; active: boolean };

export function isDentalWorkspace(industry: unknown, specialty: unknown): boolean {
  return industry === 'health' && specialty === 'dentistry';
}

export function initialHealthSpecialty(industry: unknown, value: unknown): { healthSpecialty?: 'dentistry' } {
  if (value == null || value === '' || value === 'general') return {};
  if (isDentalWorkspace(industry, value)) return { healthSpecialty: 'dentistry' };
  throw new Error('Selecciona una especialidad válida para el perfil de la empresa.');
}

// Suggestions for the clinic to confirm. No fees or durations are presumed.
export const STARTER_DENTAL_SERVICES: ReadonlyArray<Readonly<DentalService>> = [
  { id: 'valoracion', name: 'Valoración odontológica', durationMinutes: null, active: false },
  { id: 'limpieza', name: 'Limpieza dental', durationMinutes: null, active: false },
  { id: 'blanqueamiento', name: 'Blanqueamiento dental', durationMinutes: null, active: false },
  { id: 'diseno-sonrisa', name: 'Valoración para diseño de sonrisa', durationMinutes: null, active: false },
];

export function normalizeDentalCatalog(value: unknown): DentalService[] | null {
  if (!Array.isArray(value) || value.length > 60) return null;
  const ids = new Set<string>(), names = new Set<string>();
  const services: DentalService[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(item.id) || ids.has(item.id)) return null;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const key = name.toLocaleLowerCase('es');
    const duration = item.durationMinutes;
    if (!name || name.length > 120 || names.has(key) || typeof item.active !== 'boolean' ||
      (duration !== null && (!Number.isInteger(duration) || duration < 5 || duration > 720))) return null;
    ids.add(item.id);
    names.add(key);
    services.push({ id: item.id, name, durationMinutes: duration, active: item.active });
  }
  return services;
}

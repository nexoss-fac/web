export const clinicalHistoryKeys = [
  'bloodType', 'allergies', 'personalHistory', 'chronicConditions', 'surgicalHistory',
  'smokingHabits', 'currentMedications', 'familyHistory', 'generalClinicalInfo',
] as const;
export type ClinicalHistoryKey = typeof clinicalHistoryKeys[number];

export const indicationSections = ['Cómo usar', 'Precauciones', 'Seguimiento', 'Preparación', 'Qué llevar', 'Vía de administración', 'Cuándo contactar a la clínica'] as const;
export type IndicationSection = typeof indicationSections[number];

export function addIndicationSection(value: string, section: IndicationSection): string {
  const label = section + ':';
  if (value.split(/\r?\n/).some(line => line.trimStart().startsWith(label))) return value;
  return (value.trimEnd() ? value.trimEnd() + '\n' : '') + label + ' ';
}

export function recentMedicationNames(prescriptions: ReadonlyArray<{ medication_name?: unknown }>): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const row of prescriptions) {
    if (typeof row.medication_name !== 'string') continue;
    const name = row.medication_name.trim();
    const key = name.toLocaleLowerCase('es');
    if (!name || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
    if (names.length >= 25) break;
  }
  return names;
}

export function patientClinicalHistory(patient: Record<string, unknown>): Record<ClinicalHistoryKey, string> {
  return Object.fromEntries(clinicalHistoryKeys.map(key => {
    const value = patient[key.replace(/[A-Z]/g, l => '_' + l.toLowerCase())];
    return [key, typeof value === 'string' ? value : ''];
  })) as Record<ClinicalHistoryKey, string>;
}

export function removeEmptyIndicationSections(value: string): string {
  const emptySections = new Set<string>(indicationSections.map(section => section + ':'));
  return value.split(/\r?\n/).filter(line => !emptySections.has(line.trim())).join('\n').trim();
}

export const clinicalReportHeadings = [
  'Motivo de consulta', 'Antecedentes', 'Enfermedad actual', 'Examen físico',
  'Impresión diagnóstica', 'Plan de tratamiento',
] as const;

export function addClinicalReportOutline(value: string): string {
  const present = new Set(value.split(/\r?\n/).map(line => line.split(':', 1)[0].trim()));
  const missing = clinicalReportHeadings.filter(heading => !present.has(heading));
  if (!missing.length) return value;
  return [value.trimEnd(), missing.map(heading => heading + ': ').join('\n\n')].filter(Boolean).join('\n\n');
}

export function removeEmptyClinicalReportHeadings(value: string): string {
  const headings = new Set<string>(clinicalReportHeadings.map(heading => heading + ':'));
  const lines = value.split(/\r?\n/).filter(line => !/^\s*(?:[•*-]|\d{1,3}[.)])\s*$/.test(line));
  return lines.filter((line, i) => {
    if (!headings.has(line.trim())) return true;
    const next = lines.slice(i + 1).find(candidate => candidate.trim());
    return !!next && !clinicalReportHeadings.some(heading => next.trimStart().startsWith(heading + ':'))
      && !/^\s*##\s+/.test(next);
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function printableClinicalDocument(kind: 'reports' | 'prescriptions' | 'examOrders', item: Record<string, unknown>) {
  const field = (key: string) => typeof item[key] === 'string' ? item[key].trim() : '';
  if (kind === 'reports') return { documentType: 'report' as const, title: field('title'), content: field('patient_visible_content') };
  if (kind === 'examOrders') {
    const title = field('exam_name');
    return { documentType: 'examOrder' as const, title, content: [title && 'Examen: ' + title, field('instructions')].filter(Boolean).join('\n\n') };
  }
  const title = field('medication_name');
  const directions = [['Medicamento', title], ['Dosis', field('dosage')], ['Frecuencia', field('frequency')], ['Duración', field('duration')], ['Indicaciones', field('instructions')]];
  return { documentType: 'prescription' as const, title: 'Récipe médico', content: directions.filter(([, value]) => value).map(([key, value]) => key + ': ' + value).join('\n') };
}

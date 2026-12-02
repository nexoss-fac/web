export const dentitions = ['permanent', 'temporary', 'mixed'] as const;
export type DentalDentition = typeof dentitions[number];
export const dentitionLabel: Record<DentalDentition, string> = {
  permanent: 'Permanente', temporary: 'Temporal', mixed: 'Mixta',
};
export const dentalSurfaces = ['whole', 'mesial', 'distal', 'vestibular', 'internal', 'occlusal', 'incisal'] as const;
export type DentalSurface = typeof dentalSurfaces[number];
export type DentalMark = { tooth: string; surface: DentalSurface; note: string };
export type DentalChart = { dentition: DentalDentition; marks: DentalMark[]; notes: string };
export type DentalRevision = { revision: number; author: string; savedAt: string };
export type DentalChartResponse = {
  chart: DentalChart | null;
  revision: number;
  latestRevision: number;
  history: DentalRevision[];
  nextBefore: number | null;
  canEdit: boolean;
};
export const dentalArches = {
  permanent: [
    ['18', '17', '16', '15', '14', '13', '12', '11', '21', '22', '23', '24', '25', '26', '27', '28'],
    ['48', '47', '46', '45', '44', '43', '42', '41', '31', '32', '33', '34', '35', '36', '37', '38'],
  ],
  temporary: [
    ['55', '54', '53', '52', '51', '61', '62', '63', '64', '65'],
    ['85', '84', '83', '82', '81', '71', '72', '73', '74', '75'],
  ],
} as const;
const validTeeth = new Set<string>([...dentalArches.permanent.flat(), ...dentalArches.temporary.flat()]);
export const emptyDentalChart = (): DentalChart => ({ dentition: 'permanent', marks: [], notes: '' });

export function dentalSurfacesFor(tooth: string): DentalSurface[] {
  if (!validTeeth.has(tooth)) return [];
  return ['whole', 'mesial', 'distal', 'vestibular', 'internal', Number(tooth[1]) > 3 ? 'occlusal' : 'incisal'];
}

export function surfaceLabel(surface: DentalSurface, tooth: string): string {
  if (surface === 'internal') return ['1', '2', '5', '6'].includes(tooth[0]) ? 'Palatina' : 'Lingual';
  const labels = { whole: 'Pieza completa', mesial: 'Mesial', distal: 'Distal', vestibular: 'Vestibular', occlusal: 'Oclusal', incisal: 'Incisal' };
  return labels[surface];
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOnly = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);

export function validateDentalChartSave(value: unknown): { revision: number; chart: DentalChart } | null {
  if (!isObject(value) || !hasOnly(value, ['revision', 'chart']) || typeof value.revision !== 'number'
      || !Number.isInteger(value.revision) || value.revision < 0 || value.revision >= 2147483647) return null;
  const chart = value.chart;
  if (!isObject(chart) || !hasOnly(chart, ['dentition', 'marks', 'notes'])
      || !dentitions.includes(chart.dentition as DentalDentition)
      || !Array.isArray(chart.marks) || chart.marks.length > validTeeth.size * 6 || !validText(chart.notes, 2000)) return null;
  const marks: DentalMark[] = [];
  const seen = new Set<string>();
  for (const mark of chart.marks) {
    if (!isObject(mark) || !hasOnly(mark, ['tooth', 'surface', 'note']) || typeof mark.tooth !== 'string'
        || !dentalSurfacesFor(mark.tooth).includes(mark.surface as DentalSurface)
        || !validText(mark.note, 240) || !mark.note.trim()) return null;
    const key = `${mark.tooth}:${mark.surface}`;
    if (seen.has(key)) return null;
    seen.add(key);
    marks.push({ tooth: mark.tooth, surface: mark.surface as DentalSurface, note: mark.note.trim() });
  }
  marks.sort((a, b) => a.tooth.localeCompare(b.tooth) || dentalSurfaces.indexOf(a.surface) - dentalSurfaces.indexOf(b.surface));
  return { revision: value.revision, chart: { dentition: chart.dentition as DentalDentition, marks, notes: chart.notes.trim() } };
}

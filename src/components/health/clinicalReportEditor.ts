import { clinicalReportHeadings } from './clinicalWorkflow.ts';

export const examMeasureFields = [
  { key: 'pani', label: 'PANI', unit: 'mmHg', hint: 'Sistólica/diastólica' },
  { key: 'fc', label: 'FC', unit: 'lpm', hint: '' },
  { key: 'spo2', label: 'SatO₂', unit: '%', hint: '' },
  { key: 'capillary', label: 'Llenado capilar', unit: 's', hint: '' },
  { key: 'weight', label: 'Peso', unit: 'kg', hint: '' },
] as const;
export type ExamMeasureKey = (typeof examMeasureFields)[number]['key'];
export type ExamMeasures = Partial<Record<ExamMeasureKey,string>>;

export function describeExamMeasures(input: ExamMeasures) {
  const lines: string[] = [];
  for (const { key, label, unit } of examMeasureFields) {
    const value = input[key]?.trim();
    if (!value) continue;
    const valid = key === 'pani' ? /^\d{1,3}\s*\/\s*\d{1,3}$/.test(value) : key === 'capillary' ? /^(?:[<>≤≥]\s*)?\d{1,4}(?:[,.]\d{1,3})?$/.test(value)
      : /^\d{1,4}(?:[,.]\d{1,3})?$/.test(value);
    if (!valid) return { error: 'Revisa el formato de ' + label + '.' } as const;
    lines.push(label + ': ' + value.replace(/\s*\/\s*/g, '/').replace(/^([<>≤≥])\s+/, '$1') + ' ' + unit);
  }
  return { lines } as const;
}

/** Update recognized measurements in the exam section, without rewriting other clinical notes. */
export function mergeExamMeasureLines(value: string, measurements: string[]): string {
  if (!measurements.length) return value;
  const rows = value.split(/\r?\n/);
  const start = rows.findIndex(row => /^\s*Examen físico:/.test(row));
  if (start < 0) return [value.trimEnd(), 'Examen físico:\n' + measurements.join('\n')].filter(Boolean).join('\n\n');
  const next = rows.findIndex((row, index) => index > start
    && (/^\s*##\s+/.test(row) || clinicalReportHeadings.some(heading => row.trimStart().startsWith(heading + ':'))));
  const end = next < 0 ? rows.length : next;
  const matchedLabels = measurements.map(line => line.slice(0,line.indexOf(':') + 1));
  const previous = rows.slice(start + 1,end).filter(line => !matchedLabels.some(label => line.trimStart().startsWith(label)));
  return [...rows.slice(0,start+1),...measurements,...previous,...rows.slice(end)].join('\n');
}

export function ageAtIssue(dob: unknown, issued: Date): string {
  if (!Number.isFinite(issued.getTime())) return '';
  const raw = dob instanceof Date && Number.isFinite(dob.getTime()) ? dob.toISOString() : typeof dob === 'string' ? dob : '';
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/);
  if (!match) return '';
  const [, year, month, day] = match.map(Number);
  const parsed = new Date(raw.slice(0,10)+'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== raw.slice(0,10)) return '';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('es-VE', {timeZone:'America/Caracas',year:'numeric',month:'numeric',day:'numeric'}).formatToParts(issued).map(p=>[p.type, Number(p.value)]));
  const months = (parts.year - year)*12 + parts.month - month - (parts.day < day ? 1 : 0);
  if (months < 0) return '';
  const years = Math.floor(months/12);
  return years > 0 ? years + (years === 1 ? ' año' : ' años') : months + (months === 1 ? ' mes' : ' meses');
}

export function insertReportList(text: string, start: number, end: number, ordered: boolean) {
  const first = text.lastIndexOf('\n',start - 1) + 1;
  const lastBoundary = text.indexOf('\n',Math.max(start,end === start ? end : end-1));
  const last = lastBoundary === -1 ? text.length : lastBoundary;
  const block = text.slice(first,last);
  const heading = clinicalReportHeadings.some(h=>block.trimStart().startsWith(h+':')) || /^\s*##\s/.test(block);
  const previous = text.slice(0,first).trimEnd().split('\n').at(-1)?.match(/^\s*(\d{1,3})[.)]\s/);
  const firstNumber = previous ? Number(previous[1])+1 : 1;
  const marker = (i: number) => ordered ? (firstNumber + i) + '. ' : '• ';
  if (heading || start === end) {
    const item = (block.trim() ? '\n' : '') + marker(0);
    return { text: text.slice(0,last) + item + text.slice(last), cursor: last + item.length };
  }
  const updated = block.split('\n').map((line,index)=>marker(index) + line.trim().replace(/^(?:[•*-]|\d{1,3}[.)])\s+/, '')).join('\n');
  return {text:text.slice(0,first)+updated+text.slice(last),cursor:first+updated.length};
}

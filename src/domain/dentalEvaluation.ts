export const dentalEvaluationFields = [
  { key:'reason', label:'Motivo de consulta y evolución' },
  { key:'extraoral', label:'Hallazgos extraorales' },
  { key:'intraoral', label:'Hallazgos intraorales' },
  { key:'periodontal', label:'Hallazgos periodontales' },
  { key:'studies', label:'Exámenes e imágenes revisados' },
  { key:'diagnosis', label:'Impresión diagnóstica del profesional' },
  { key:'observations', label:'Observaciones y seguimiento' },
] as const;
export type DentalEvaluationKey = (typeof dentalEvaluationFields)[number]['key'];
export type DentalEvaluationFields = Partial<Record<DentalEvaluationKey,string>>;
export const DENTAL_EVALUATION_LIMIT = 3000;

export function normalizeDentalEvaluation(value:unknown):DentalEvaluationFields|null {
  if (!value || typeof value!=='object' || Array.isArray(value)) return null;
  const allowed=new Set<string>(dentalEvaluationFields.map(f=>f.key));
  const result:DentalEvaluationFields={};
  for(const [key,raw] of Object.entries(value)) {
    if(!allowed.has(key) || typeof raw!=='string' || raw.length>DENTAL_EVALUATION_LIMIT || raw.includes('\0'))return null;
    const content=raw.trim();
    if(content)result[key as DentalEvaluationKey]=content;
  }
  return Object.keys(result).length ? result : null;
}
export const dentalEvaluationPath = (patientId:string) => '/api/health/patients/'+encodeURIComponent(patientId)+'/dental-evaluation';

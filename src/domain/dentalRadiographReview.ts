import { dentalStudyPath } from './dentalStudies.ts';

export const dentalRadiographQualities = ['assessable', 'limited', 'not-assessable'] as const;
export type DentalRadiographQuality = typeof dentalRadiographQualities[number];

export const dentalRadiographTextFields = [
  { key: 'technicalLimits', label: 'Calidad técnica y limitaciones', max: 1000 },
  { key: 'findings', label: 'Hallazgos observados y zona o pieza', max: 2500 },
  { key: 'impression', label: 'Impresión clínica provisional', max: 2000 },
  { key: 'nextStep', label: 'Próximo paso o tratamiento a considerar', max: 2000 },
] as const;

type DentalRadiographTextKey = typeof dentalRadiographTextFields[number]['key'];
export type DentalRadiographReview = Record<DentalRadiographTextKey, string> & { quality: DentalRadiographQuality };
export type DentalRadiographReviewVersion = { revision: number; reviewedAt: string; reviewer: string };
export type DentalRadiographSnapshot = DentalRadiographReviewVersion & { assessment: DentalRadiographReview };

export function emptyDentalRadiographReview(): DentalRadiographReview {
  return { quality: 'assessable', technicalLimits: '', findings: '', impression: '', nextStep: '' };
}

export function dentalRadiographReviewPath(patientId: string, studyId: string) {
  return dentalStudyPath(patientId) + '/' + encodeURIComponent(studyId) + '/review';
}

export const MAX_DENTAL_RADIOGRAPH_REVISION = 2147483647;

export function parseDentalRadiographReview(input: unknown): { revision: number; assessment: DentalRadiographReview } | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const candidate = input as Record<string, unknown>;
  if (Object.keys(candidate).sort().join(',') !== 'assessment,revision') return null;
  const { revision, assessment: fields } = candidate;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0 || revision >= MAX_DENTAL_RADIOGRAPH_REVISION
      || !fields || typeof fields !== 'object' || Array.isArray(fields)) return null;
  const submitted = fields as Record<string, unknown>;
  if (Object.keys(submitted).length !== dentalRadiographTextFields.length + 1) return null;
  const quality = dentalRadiographQualities.find(value => value === submitted.quality);
  if (!quality) return null;
  const assessment = { ...emptyDentalRadiographReview(), quality };
  for (const { key, max } of dentalRadiographTextFields) {
    const value = submitted[key];
    if (typeof value !== 'string' || value.length > max || /\u0000/.test(value)) return null;
    assessment[key] = value.trim();
  }
  if (!assessment.nextStep || (quality !== 'assessable' && !assessment.technicalLimits)) return null;
  if (quality !== 'not-assessable' && !assessment.findings) return null;
  if (quality === 'not-assessable' && (assessment.findings || assessment.impression)) return null;
  return { revision, assessment };
}

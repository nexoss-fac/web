export const DENTAL_STUDY_MAX_BYTES = 6 * 1024 * 1024;
export const DENTAL_STUDY_PAGE_SIZE = 50;

export const dentalStudyKindLabels = {
  photograph: 'Fotografía clínica',
  radiograph: 'Radiografía',
} as const;

export const dentalStudyMimes = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
} as const;

export type DentalStudyKind = keyof typeof dentalStudyKindLabels;
export type DentalStudyMime = keyof typeof dentalStudyMimes;

export interface DentalStudyMetadata {
  id: string;
  kind: DentalStudyKind;
  studyDate: string;
  label: string;
  consultationId: string | null;
  mimeType: DentalStudyMime;
  sizeBytes: number;
  uploadedAt: string;
}

export function dentalStudyFilename(study: DentalStudyMetadata): string {
  const kind = study.kind === 'radiograph' ? 'radiografia' : 'foto-clinica';
  return `${kind}-${study.studyDate}-${study.id.slice(0, 8)}.${dentalStudyMimes[study.mimeType]}`;
}

export function dentalStudyPath(patientId: string, studyId?: string): string {
  const base = `/api/health/patients/${encodeURIComponent(patientId)}/dental-studies`;
  return studyId ? `${base}/${encodeURIComponent(studyId)}/file` : base;
}

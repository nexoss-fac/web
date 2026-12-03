export const MEDICAL_ATTACHMENT_MAX_BYTES = 12 * 1024 * 1024;
export const medicalAttachmentLabels = {
  labResult: 'Resultado de laboratorio', imaging: 'Imagen o radiografía', externalReport: 'Informe o examen externo',
} as const;

export function medicalAttachmentPath(patientId: string, attachmentId?: string) {
  const root = '/api/health/patients/' + encodeURIComponent(patientId) + '/medical-attachments';
  return attachmentId ? root + '/' + encodeURIComponent(attachmentId) + '/file' : root;
}

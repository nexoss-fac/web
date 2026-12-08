export const DELIVERY_PROOF_MAX_BYTES = 5 * 1024 * 1024;
export const DELIVERY_PROOF_PHOTO_INPUT_MAX_BYTES = 12 * 1024 * 1024;
export const deliveryProofExtensions = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
} as const;
export type DeliveryProofMime = keyof typeof deliveryProofExtensions;
export type DeliveryProof = {
  id: string;
  invoiceNumber: string;
  mimeType: DeliveryProofMime;
  sizeBytes: number;
  storedSizeBytes: number;
  uploadedAt: string;
};
export const isDeliveryProofIndustry = (industry: unknown): boolean =>
  industry === 'manufacturing' || industry === 'food_manufacturing';
export function deliveryProofFilename(proof: Pick<DeliveryProof, 'id' | 'mimeType'>) {
  return `comprobante-entrega-${proof.id.slice(0, 8)}.${deliveryProofExtensions[proof.mimeType]}`;
}

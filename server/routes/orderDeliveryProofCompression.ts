import { DELIVERY_PROOF_MAX_BYTES } from '../../src/domain/orderDeliveryProof.ts';
import { packMedicalAttachment, unpackMedicalAttachment } from './medicalAttachmentStorage.ts';

type ProofEncoding = 'identity' | 'gzip';

export async function encodeProofPdf(original: Buffer, hash: string, pack = packMedicalAttachment):
    Promise<{ bytes: Buffer; encoding: ProofEncoding }> {
  // Compress only the storage envelope, never rewrite the PDF. In particular,
  // signature verification independently sees the exact input bytes on download.
  try {
    const candidate = await pack(original);
    if(candidate.codec==='gzip' && candidate.bytes.length<original.length && candidate.sha256===hash) {
      const decoded = await decodeStoredProof(candidate.bytes,'gzip',original.length,hash);
      if(decoded?.equals(original)) return {bytes:candidate.bytes,encoding:'gzip'};
    }
  } catch {
    // Compression is an optimization, not a condition for accepting a valid PDF.
  }
  return {bytes:original,encoding:'identity'};
}

export async function decodeStoredProof(bytes: Buffer, encoding: unknown, originalSize: number, hash: string): Promise<Buffer | null> {
  if(!Number.isSafeInteger(originalSize) || originalSize < 1 || originalSize > DELIVERY_PROOF_MAX_BYTES) return null;
  try {
    return await unpackMedicalAttachment(bytes,encoding,originalSize,hash);
  } catch {
    return null;
  }
}

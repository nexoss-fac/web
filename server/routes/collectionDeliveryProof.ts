import { createHash } from 'node:crypto';
import { sniffDentalStudyFile } from './dentalStudyFiles.ts';

export const collectionDeliveryProofMaxBytes = 5 * 1024 * 1024;

export function readCollectionDeliveryProof(data: unknown) {
  if (typeof data !== 'string' || data.length === 0 || data.length > 4 * Math.ceil(collectionDeliveryProofMaxBytes / 3)
      || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.toString('base64') !== data) return null;
  const mime = sniffDentalStudyFile(bytes, collectionDeliveryProofMaxBytes);
  if (!mime) return null;
  return { data, mime, hash: createHash('sha256').update(bytes).digest('hex') };
}

import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { createHash } from 'node:crypto';
import { MEDICAL_ATTACHMENT_MAX_BYTES } from '../../src/domain/medicalAttachments.ts';

const compress = promisify(gzip);
const decompress = promisify(gunzip);
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export async function packMedicalAttachment(original: Buffer) {
  if (original.length < 1 || original.length > MEDICAL_ATTACHMENT_MAX_BYTES) throw new Error('Invalid size');
  const zipped = await compress(original, { level: 6 });
  const useGzip = zipped.length < original.length;
  return { bytes: useGzip ? zipped : original, codec: useGzip ? 'gzip' : 'identity', sha256: digest(original) };
}

export async function unpackMedicalAttachment(bytes: Buffer, codec: unknown, size: number, sha256: string) {
  if (!Number.isInteger(size) || size < 1 || size > MEDICAL_ATTACHMENT_MAX_BYTES || bytes.length < 1
    || bytes.length > size || (codec !== 'gzip' && codec !== 'identity')) throw new Error('Invalid attachment storage');
  const original = codec === 'gzip' ? await decompress(bytes, { maxOutputLength: size }) : bytes;
  if (original.length !== size || digest(original) !== sha256) throw new Error('Invalid attachment checksum');
  return original;
}

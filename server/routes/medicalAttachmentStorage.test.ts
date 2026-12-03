import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { packMedicalAttachment, unpackMedicalAttachment } from './medicalAttachmentStorage.ts';
import { MEDICAL_ATTACHMENT_MAX_BYTES } from '../../src/domain/medicalAttachments.ts';

test('stores a smaller representation and restores every original byte', async () => {
  const original = Buffer.from('Documento ficticio.\n'.repeat(12_000));
  const packed = await packMedicalAttachment(original);
  assert.equal(packed.codec,'gzip');
  assert.ok(packed.bytes.length < original.length / 10);
  assert.deepEqual(await unpackMedicalAttachment(packed.bytes, packed.codec, original.length, packed.sha256),original);
});

test('never increases stored size and rejects corrupted bytes or a mismatched bound', async () => {
  const original = randomBytes(64);
  const packed = await packMedicalAttachment(original);
  assert.equal(packed.codec,'identity');
  assert.deepEqual(await unpackMedicalAttachment(packed.bytes, packed.codec, original.length, packed.sha256),original);
  await assert.rejects(unpackMedicalAttachment(Buffer.alloc(64),packed.codec,original.length,packed.sha256));
  const zipped = await packMedicalAttachment(Buffer.alloc(100_000));
  await assert.rejects(unpackMedicalAttachment(zipped.bytes,zipped.codec,1024,zipped.sha256));
  await assert.rejects(packMedicalAttachment(Buffer.alloc(MEDICAL_ATTACHMENT_MAX_BYTES+1)));
});

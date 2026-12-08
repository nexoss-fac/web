import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { encodeProofPdf, decodeStoredProof } from './orderDeliveryProofCompression.ts';

const sha = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');
test('the lossless envelope preserves exact PDF bytes even with embedded signature markers',async()=>{
  const pdf = Buffer.from('%PDF-1.7\n' + '% Fictitious signed PDF payload\n'.repeat(80000) +
    '/Type /Sig /ByteRange [0 10 20 30] /Contents <deadbeef>\n');
  const hash=sha(pdf);
  const stored=await encodeProofPdf(pdf,hash);
  assert.equal(stored.encoding,'gzip');
  assert.ok(stored.bytes.length<pdf.length);
  assert.deepEqual(await decodeStoredProof(stored.bytes,'gzip',pdf.length,hash),pdf);
  assert.equal(await decodeStoredProof(stored.bytes,'gzip',pdf.length,'0'.repeat(64)),null);
  assert.equal(await decodeStoredProof(stored.bytes,'gzip',10,hash),null);
  assert.equal(await decodeStoredProof(stored.bytes,'bogus',pdf.length,hash),null);
});
test('no saving or failed optimization uses an unmodified fallback',async()=>{
  const original=randomBytes(80);
  const hash=sha(original);
  assert.deepEqual(await encodeProofPdf(original,hash),{bytes:original,encoding:'identity'});
  assert.deepEqual(await encodeProofPdf(original,hash,async()=>{throw new Error('broken compressor');}),{bytes:original,encoding:'identity'});
  assert.deepEqual(await encodeProofPdf(original,hash,async()=>({bytes:Buffer.from('bad gzip'),codec:'gzip',sha256:hash})),{bytes:original,encoding:'identity'});
});

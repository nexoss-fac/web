import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCollectionDeliveryProof, collectionDeliveryProofMaxBytes } from './collectionDeliveryProof.ts';
import { caracasDeliveryDay, commercialDeliveryDates } from '../../src/domain/commercialDeliveryDate.ts';

test('uses the actual Caracas calendar day and starts due and shelf dates from that day', () => {
  const now=new Date('2026-12-15T02:00:00Z');
  assert.equal(caracasDeliveryDay(now),'2026-12-14');
  const dates=commercialDeliveryDates('2026-12-08',now)!;
  assert.equal(dates.dispatchedAt.toISOString(),'2026-12-08T16:00:00.000Z');
  assert.equal(dates.dueAt.toISOString(),'2026-12-23T16:00:00.000Z');
  assert.equal(dates.visitDueAt.toISOString(),'2026-12-11T16:00:00.000Z');
  for(const date of ['2026-12-15','2026-02-31','08/12/2026','2026-2-1','2026-00-05',null]) assert.equal(commercialDeliveryDates(date,now),null);
});

test('accepts a PDF only from canonical bytes and caps the upload',()=>{
  const sample=Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\nstartxref\n9\n%%EOF\n').toString('base64');
  assert.equal(readCollectionDeliveryProof(sample)?.mime,'application/pdf');
  assert.equal(readCollectionDeliveryProof(sample)?.hash.length,64);
  assert.equal(readCollectionDeliveryProof(sample+'\n'),null);
  assert.equal(readCollectionDeliveryProof(Buffer.from('<html>recibo</html>').toString('base64')),null);
  assert.equal(readCollectionDeliveryProof(Buffer.alloc(collectionDeliveryProofMaxBytes+1).toString('base64')),null);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {exactPaymentRate,normalizePaymentRate,paymentUsdCents} from './paymentReceiptDraft.ts';

test('calcula el abono por céntimos y no usa una tasa inventada',()=>{
  assert.equal(paymentUsdCents('2.100,00','42'),5000);
  assert.equal(paymentUsdCents('1,00','6,4'),16);
  assert.equal(paymentUsdCents('2300',''),null);
  assert.equal(normalizePaymentRate('42,12345'),null);
  assert.equal(exactPaymentRate('2026-12-02',{status:'synced',officialDate:'2026-12-03',rate:48},{'2026-12-01':40}),'');
  assert.equal(exactPaymentRate('2026-12-02',{status:'synced',officialDate:'2026-12-03',rate:48},{'2026-12-02':42.125}),'42.1250');
});

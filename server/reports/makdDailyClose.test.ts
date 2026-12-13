import assert from 'node:assert/strict';
import test from 'node:test';
import { dueCashCloseDay, previewMakdCashClose } from './makdDailyClose.ts';
import { MAKD_CREDIT_COMPANY_ID as ID } from '../../src/domain/makdCreditCompany.ts';

const due = new Date('2026-12-14T00:00:00Z');
const employee = { tenantId: ID, status: 'active', role: 'admin', email: 'staff@example.com', emailVerified: true, cashCloseNotices: true };
test('20:00 Caracas is 00:00 UTC next day; keeps the local report date', () => {
  assert.equal(dueCashCloseDay(new Date('2026-12-13T23:59:59Z')), null);
  assert.equal(dueCashCloseDay(due), '2026-12-13');
});
test('uses the stored close; does not report financing as payments', async () => {
  const db = { companyId: ID, query: async (sql: string, args: unknown[]) => {
    assert.deepEqual(args, ['2026-12-13']); assert.match(sql, /FROM cash_closures/);
    return [{usd:'100.10', bs:'96000.02', transactions:'3', methods:[
      {cuenta:'Efectivo', moneda:'USD', monto:30}, {cuenta:'Cashea',moneda:'USD',monto:70}]}];
  }};
  const out = await previewMakdCashClose(db, [employee,{...employee,tenantId:'fitgurt'},employee,{...employee,email:'nonverified@example.com',emailVerified:false}], due);
  assert.equal(out.length,1); assert.match(out[0].message.text!, /Efectivo: USD 30.00/); assert.doesNotMatch(out[0].message.text!, /Cashea: USD 70/);
  assert.deepEqual((await previewMakdCashClose(db,[employee],new Date('2026-12-14T00:04:00Z')))[0].stableKey,out[0].stableKey);
});
test('missing close is not USD 0; a failed read is not a missing close', async () => {
  const db = { companyId: ID, query: async () => [] };
  const out=await previewMakdCashClose(db,[employee],due);
  assert.match(out[0].message.subject,/Cierre pendiente/);
  assert.doesNotMatch(out[0].message.text!,/USD 0/);
  await assert.rejects(() => previewMakdCashClose({...db,query:async()=>{throw new Error('read failed')}},[employee],due),/read failed/);
  await assert.rejects(() => previewMakdCashClose({...db,companyId:'fitgurt'},[employee],due),/fuera de MAKD/);
});

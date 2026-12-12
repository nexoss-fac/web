import test from 'node:test';
import assert from 'node:assert/strict';
import { planCasheaQuota, parseQuotaEvidence } from './casheaQuotaLink.ts';
import { casheaDetails, invoiceKey } from '../../src/domain/casheaExistingMovement.ts';

const source = { fechaTransaccion:'2026-11-10 13:30:00', factura:'#QA-008', orden:'ORDER-8', cuota:'1',
  montoAsignado:5, montoVES:4500.11, tasaCambio:900.022, banco:'BNC', cuenta:'BNC' };
const notes = (overrides = {}) => 'CASHEA_EXCEL_ROW:' + JSON.stringify({ ...source, ...overrides }) + ' | Nota histórica';
const mov = { id:'bank-1', fecha:'2026-11-10', referencia:'00765', banco:'BNC', monto_bs:'4500.11', tipo:'credito_ingreso',
  estado_conciliacion:'pendiente', notas:notes() };
const pendingPayment = {id:'payment-8', cuenta:'Cashea', monto_equivalente_usd:27, estado_liquidacion:'pendiente_banco'};
const sale = { id:'test-sale', numero_factura:'QA-008', fecha:'2026-10-01T12:00:00Z', estado:'completada',
  pagos:[pendingPayment, {id:'cash', cuenta:'Efectivo USD', monto_equivalente_usd:18, estado_liquidacion:'liquidado_inmediato'}],
  total_cashea_pendiente_usd:27, cashea_abonos:[] };
const evidenceBody = {saleId:sale.id, order:'ORDER-8', date:'2026-11-10', reference:'00765', amountBs:'4500,11'};
const evidence = parseQuotaEvidence(evidenceBody)!;

test('treats formatting only as presentation; retains leading zeroes, dates and cents', () => {
  assert.equal(invoiceKey('#qa-008'), 'QA008');
  assert.notEqual(invoiceKey('QA-8'), invoiceKey('#QA-008'));
  assert.equal(casheaDetails(mov.notas)?.orden,'ORDER-8');
  assert.equal(evidence.amountBs,450011);
  assert.equal(parseQuotaEvidence({...evidenceBody, date:'2026-02-30'}),null);
  assert.equal(parseQuotaEvidence({...evidenceBody, amountBs:'4.500,11'}),null);
});

test('applies US$5 of US$27 without settling or changing immediate payment', () => {
  const result = planCasheaQuota(mov, sale, evidence, 'actor-test');
  assert.equal(result.remaining,22);
  assert.equal(result.status,'conciliado_parcial');
  assert.deepEqual(result.payments,sale.pagos);
  assert.equal(result.entry.movimiento_bancario_id,'bank-1');
  assert.equal(result.entry.monto_ves,4500.11);
  assert.equal(result.entry.tasa_cambio,900.022);
});

test('explains why an otherwise matching historical deposit remains pending', () => {
  for (const [record, reason] of [
    [{ ...sale, estado: 'anulada' }, /factura está anulada/],
    [{ ...sale, pagos: null }, /historial de pagos válido/],
    [{ ...sale, fecha: new Date(NaN) }, /fecha válida/],
    [{ ...sale, fecha: '2026-11-11' }, /posterior al depósito/],
  ] as const) {
    assert.throws(() => planCasheaQuota(mov, record, evidence, 'actor-test'), reason);
  }
});

test('closes only at zero and retains earlier quota history and immediate payment', () => {
  const prior = planCasheaQuota(mov, sale, evidence, 'actor-test');
  const final = planCasheaQuota({...mov,id:'bank-2',referencia:'00766',notas:notes({cuota:'2,3', montoAsignado:22})},
    {...sale,total_cashea_pendiente_usd:22,cashea_abonos:prior.history}, {...evidence,reference:'00766'},'actor-test');
  assert.equal(final.remaining,0);
  assert.equal(final.status,'conciliado_total');
  assert.equal(final.payments[0].estado_liquidacion,'conciliado_en_banco');
  assert.deepEqual(final.payments[1],sale.pagos[1]);
  assert.equal(final.history.length,2);
});

test('holds unverified dates, amounts, orders, initial payments, overruns and ambiguous payment lines', () => {
  for(const patched of [{...evidence,amountBs:evidence.amountBs+1},{...evidence,date:'2026-11-11'},
    {...evidence,reference:'765'},{...evidence,order:'ORDER-OTHER'}])
    assert.throws(() => planCasheaQuota(mov,sale,patched,'test'));
  assert.throws(() => planCasheaQuota({...mov,notas:notes({cuota:'0'})},sale,evidence,'test'));
  assert.throws(() => planCasheaQuota({...mov,notas:notes({montoAsignado:28})},sale,evidence,'test'));
  assert.throws(() => planCasheaQuota(mov,{...sale,pagos:[...sale.pagos,pendingPayment]},evidence,'test'));
  assert.throws(() => planCasheaQuota(mov,{...sale,total_cashea_pendiente_usd:9},evidence,'test'));
  assert.throws(() => planCasheaQuota(mov,{...sale,estado:'anulada'},evidence,'test'));
  assert.throws(() => planCasheaQuota({...mov,estado_conciliacion:'conciliado'},sale,evidence,'test'));
});

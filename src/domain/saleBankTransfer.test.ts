import assert from 'node:assert/strict';
import test from 'node:test';
import { BANK_TRANSFER, buildSaleTransfer, salePaymentLabel, validateSaleTransfers } from './saleBankTransfer.ts';

const details = { bank: 'BNC', reference: '12345678', currency: 'Bs' as const };
const transfer = buildSaleTransfer('one', details, 45_000, 900)!;
const cash = { cuenta: 'Efectivo USD', monto_equivalente_usd: 20 };

test('contado en Bs y USD guarda banco, tasa y referencia por separado', () => {
  assert.equal(transfer.cuenta, BANK_TRANSFER);
  assert.equal(transfer.referencia, details.reference);
  assert.equal(salePaymentLabel(transfer), 'Transferencia bancaria · BNC');
  assert.equal(salePaymentLabel(cash), cash.cuenta);
  assert.equal(validateSaleTransfers([transfer], 50, 900, 'contado'), null);
  const usd = buildSaleTransfer('two', { ...details, currency: 'USD' }, 50, 900)!;
  assert.equal(usd.tasa, 1);
  assert.equal(validateSaleTransfers([usd], 50, 900, 'contado'), null);
});

test('pago mixto debe cuadrar y no admite referencia repetida', () => {
  assert.equal(validateSaleTransfers([transfer, cash], 70, 900, 'contado'), null);
  assert.match(validateSaleTransfers([transfer, cash], 85, 900, 'contado')!, /cubrir/);
  assert.match(validateSaleTransfers([transfer, cash], 60, 900, 'contado')!, /cubrir/);
  assert.match(validateSaleTransfers([transfer, {...transfer, id: 'two'}], 100, 900, 'contado')!, /referencia/);
});

test('sin crédito anticipado, sin monto inventado y sin usar caja como banco', () => {
  assert.match(validateSaleTransfers([transfer], 50, 900, 'credito')!, /abonar/);
  assert.equal(validateSaleTransfers([transfer, { cuenta: 'Cashea', monto_equivalente_usd: 70 }], 120, 900, 'credito'), null);
  assert.match(validateSaleTransfers([{...transfer, monto_equivalente_usd: 70}], 70, 900, 'contado')!, /Verifica/);
  assert.equal(buildSaleTransfer('one', { ...details, bank: 'Efectivo Bs' }, 45000, 900), null);
  assert.equal(buildSaleTransfer('one', { ...details, reference: '' }, 45000, 900), null);
  assert.equal(validateSaleTransfers([cash], 20, 900, 'contado'), null);
});

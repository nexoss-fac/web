import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePointOfSaleReference, validatePointOfSaleReferences } from './pointOfSaleReference.ts';

test('el voucher conserva ceros y letras y rechaza formatos inválidos', () => {
  assert.equal(normalizePointOfSaleReference(' 000045-AB '), '000045-AB');
  for (const invalid of ['', 'Lote', '<12>', '1'.repeat(41), 451]) assert.equal(normalizePointOfSaleReference(invalid), null);
});

test('requiere un voucher separado para cada cobro con tarjeta, incluso la inicial de Cashea', () => {
  assert.match(validatePointOfSaleReferences([{ cuenta: 'Punto de Venta' }]) || '', /voucher/);
  assert.match(validatePointOfSaleReferences([{ cuenta: 'Punto de Venta', referencia: 'Inicial 40% Cashea' }, { cuenta: 'Cashea' }]) || '', /voucher/);
  assert.match(validatePointOfSaleReferences([{ cuenta: 'POS', referencia_pos: '00123' }, { cuenta: 'Tarjeta de débito' }]) || '', /voucher/);
  assert.equal(validatePointOfSaleReferences([{ cuenta: 'Punto de Venta', referencia: 'Inicial 40% Cashea', referencia_pos: '00123' }, { cuenta: 'Cashea' }]), null);
});

test('no exige voucher para ventas sin contado u otros medios', () => {
  assert.equal(validatePointOfSaleReferences([{ cuenta: 'Pago Móvil' }, { cuenta: 'Efectivo USD' }, { cuenta: 'Transferencia bancaria' }]), null);
  assert.equal(validatePointOfSaleReferences([]), null);
});

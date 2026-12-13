import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseTransferBankOptions, findExpenseTransferAccount, isExpenseTransferBank } from './expenseTransfer.ts';

const accounts = [
  {id: 'cash', nombre: 'Efectivo Bs', moneda: 'Bs' as const, saldo: 50},
  {id: 'mobile', nombre: 'Pago Móvil (BDV)', moneda: 'Bs' as const, saldo: 50},
  {id: 'bnc', nombre: 'BNC', moneda: 'Bs' as const, saldo: 50},
  {id: 'bnc-usd', nombre: 'BNC', moneda: 'USD' as const, saldo: 50},
];

test('transferencia distingue método, banco y moneda; no usa coincidencia parcial', () => {
  assert.equal(findExpenseTransferAccount(accounts, '  bnc  ', 'Bs')?.id, 'bnc');
  assert.equal(findExpenseTransferAccount(accounts, 'BNC', 'USD')?.id, 'bnc-usd');
  assert.equal(findExpenseTransferAccount(accounts, 'BN', 'Bs'), undefined);
  assert.equal(findExpenseTransferAccount(accounts, 'BNC', 'Bs'), accounts[2]);
  assert.equal(findExpenseTransferAccount([...accounts, {...accounts[2], id: 'another'}], 'BNC', 'Bs'), undefined);
});

test('sugerencias combinan bancos sin elegir efectivo, pago móvil o POS', () => {
  assert.deepEqual(expenseTransferBankOptions(accounts, ['bnc', 'Banesco', 'Punto de Venta'], 'Bs'), ['BNC', 'Banesco']);
  for (const name of ['', 'Efectivo Bs', 'Pago Móvil (BDV)', 'Transferencia bancaria', 'Zelle', 'Cashea', '0102']) {
    assert.equal(isExpenseTransferBank(name), false, name);
  }
  assert.equal(isExpenseTransferBank('Banco de Venezuela (0102)'), true);
});

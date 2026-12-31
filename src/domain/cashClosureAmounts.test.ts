import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatClosureAccountAmounts } from './cashClosureAmounts.ts';

test('shows the recorded dollar equivalent beneath Pago Móvil and Punto de Venta', () => {
  assert.deepEqual(formatClosureAccountAmounts({ cuenta: 'Pago Móvil (BDV)', moneda: 'Bs', monto: 1234.56, monto_usd: 12.3456 }), {
    primary: '1234.56 Bs', secondary: '$12.35 USD',
  });
  assert.deepEqual(formatClosureAccountAmounts({ cuenta: 'Punto de Venta', moneda: 'Bs', monto: 2350.56, monto_usd: 22.5 }), {
    primary: '2350.56 Bs', secondary: '$22.50 USD',
  });
});

test('does not duplicate the amount for USD accounts', () => {
  assert.deepEqual(formatClosureAccountAmounts({ cuenta: 'Cashea', moneda: 'USD', monto: 20.5, monto_usd: 20.5 }), {
    primary: '$20.50', secondary: null,
  });
});

test('does not misrepresent a missing historical equivalent as zero USD', () => {
  assert.deepEqual(formatClosureAccountAmounts({ cuenta: 'Punto de Venta', moneda: 'Bs', monto: 100, monto_usd: 0 }), {
    primary: '100.00 Bs', secondary: 'Equivalente USD no registrado',
  });
  assert.equal(formatClosureAccountAmounts({ cuenta: 'Pago Móvil', moneda: 'Bs', monto: 100, monto_usd: NaN }).secondary, 'Equivalente USD no registrado');
  assert.equal(formatClosureAccountAmounts({ cuenta: 'Pago Móvil', moneda: 'Bs', monto: 0, monto_usd: 0 }).secondary, '$0.00 USD');
});

test('preserves the stored equivalent independently of any live exchange rate', () => {
  const historical = Object.freeze({ cuenta: 'Pago Móvil', moneda: 'Bs' as const, monto: 1000, monto_usd: 2.25 });
  assert.equal(formatClosureAccountAmounts(historical).secondary, '$2.25 USD');
  assert.deepEqual(historical, { cuenta: 'Pago Móvil', moneda: 'Bs', monto: 1000, monto_usd: 2.25 });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCasheaSplit } from './casheaSplit.ts';

test('uses the exact dollar amount and computes the remainder and six installments', () => {
  for (const value of ['25,50', '25.50']) {
    assert.deepEqual(calculateCasheaSplit(100, { mode: 'usd', value }, 6), {
      initialUsd: 25.5, pendingUsd: 74.5, installmentUsd: 12.42, initialPercent: 25.5,
    });
  }
});

test('retains the percentage option and balances the amounts to the cent', () => {
  assert.deepEqual(calculateCasheaSplit(99.99, { mode: 'percent', value: 40 }, 3), {
    initialUsd: 40, pendingUsd: 59.99, installmentUsd: 20, initialPercent: 40,
  });
  assert.equal(calculateCasheaSplit(39.99, { mode: 'usd', value: '39.98' }, 3)?.pendingUsd, 0.01);
});

test('supports full financing with zero initial payment', () => {
  assert.deepEqual(calculateCasheaSplit(75, { mode: 'usd', value: '0' }, 3), {
    initialUsd: 0, pendingUsd: 75, installmentUsd: 25, initialPercent: 0,
  });
  assert.equal(calculateCasheaSplit(75, { mode: 'percent', value: 0 }, 3)?.pendingUsd, 75);
});

test('rejects invalid amounts and any amount leaving no Cashea balance', () => {
  for (const value of ['', '-1', '12.345', '100', '100.01', '1e1', '12,3,4', '99999999999999999']) {
    assert.equal(calculateCasheaSplit(100, { mode: 'usd', value }, 3), null, value);
  }
  assert.equal(calculateCasheaSplit(0, { mode: 'usd', value: '0' }, 3), null);
  assert.equal(calculateCasheaSplit(0.01, { mode: 'percent', value: 99 }, 3), null);
});

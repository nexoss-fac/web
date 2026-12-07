import test from 'node:test';
import assert from 'node:assert/strict';
import { getProductionUnitCost } from './productionUnitCost.ts';

test('a material can store its exact cost per gram without a stock count', () => {
  assert.equal(getProductionUnitCost('unit', '0.32', '', ''), 0.32);
  assert.equal(getProductionUnitCost('unit', '0.1461498', '', ''), 0.1461498);
  assert.equal(getProductionUnitCost('unit', '', '', ''), 0);
});

test('the purchase total uses the amount purchased and preserves an explicit zero', () => {
  assert.equal(getProductionUnitCost('purchase', '40', '32', '100'), 0.32);
  assert.equal(getProductionUnitCost('purchase', '40', '0', '100'), 0);
  assert.equal(getProductionUnitCost('purchase', '', '1', '0.5'), 2);
});

test('invalid inputs never substitute the previous price or a sample default', () => {
  for (const quantity of ['', '0', '-1', 'Infinity']) {
    assert.equal(getProductionUnitCost('purchase', '40', '32', quantity), null);
  }
  assert.equal(getProductionUnitCost('purchase', '', '', '100'), null);
  assert.equal(getProductionUnitCost('unit', '-1', '', ''), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestSaleLots, validateSaleLots, type AvailableSaleLot } from './saleLotAllocation.ts';

const lot = (id: string, expiresOn: string, availableUnits: number,
  extra: Partial<AvailableSaleLot> = {}): AvailableSaleLot =>
  ({ id, code: id, productId: 'Y150', expiresOn, availableUnits, released: true, ...extra });
const today = '2026-12-07';
const data = [
  lot('late', '2027-01-03', 5), lot('early', '2026-12-09', 3),
  lot('expired', '2026-12-06', 50), lot('hold', '2026-12-08', 40, { released: false }),
  lot('large', '2026-12-08', 20, { productId: 'Y1K' }),
];

test('offers first-expiring released stock for the requested presentation and splits across lots', () => {
  assert.deepEqual(suggestSaleLots(data, 'Y150', 4, today), [
    { lotId: 'early', units: 3 }, { lotId: 'late', units: 1 },
  ]);
  assert.equal(suggestSaleLots(data, 'Y150', 9, today), null);
  assert.equal(suggestSaleLots(data, 'Y150', 1, '2026-02-31'), null);
});
test('cashier may confirm a different eligible lot, but not duplicates, held stock or over-allocation', () => {
  assert.equal(validateSaleLots(data, 'Y150', 4, today, [{ lotId: 'late', units: 4 }]), true);
  assert.equal(validateSaleLots(data, 'Y150', 4, today, [{ lotId: 'early', units: 4 }]), false);
  assert.equal(validateSaleLots(data, 'Y150', 4, today, [{ lotId: 'hold', units: 4 }]), false);
  assert.equal(validateSaleLots(data, 'Y150', 2, today, [{ lotId: 'early', units: 1 }, { lotId: 'early', units: 1 }]), false);
});

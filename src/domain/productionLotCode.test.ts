import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productionLotCodes, eligibleLabelLots, formatProductionLabelDate } from './productionLotCode.ts';

test('both package sizes share one lot without sharing a presentation code', () => {
  const values = productionLotCodes('MP-20261205-01', [
    { id: 'large', name: 'Yogur firme natural 1000g' },
    { id: 'small', name: 'Yogur firme natural 150 g' },
  ]);
  assert.equal(values.get('large'), 'MP-20261205-01-1KG');
  assert.equal(values.get('small'), 'MP-20261205-01-150G');
});
test('ambiguous and duplicate package weights use distinct ordered suffixes', () => {
  const values = [
    { id: 'z', name: 'Yogur 1 kg' },
    { id: 'a', name: 'Yogur 1000g' },
    { id: 'b', name: 'Yogur 1,5 kg' },
  ];
  const batch = 'MP-TEST';
  const codes = productionLotCodes(batch, values);
  assert.equal(codes.get('a'), 'MP-TEST-P01');
  assert.equal(codes.get('b'), 'MP-TEST-P02');
  assert.equal(codes.get('z'), 'MP-TEST-P03');
  assert.equal(productionLotCodes(batch, values.reverse()).get('z'), codes.get('z'));
});

test('printing only offers current released lots for the exact presentation', () => {
  const item = { id: 'one', name: 'Yogur 1 kg' };
  const b = { id: 'a', batch_code: 'MP-01', expires_on: '2027-02-06',
    released_at: '2026-12-07T02:00:00Z', data: { outputs: [item] } };
  assert.deepEqual(eligibleLabelLots([
    { ...b, id: 'held', released_at: null },
    { ...b, id: 'expired', expires_on: '2026-12-06' },
    { ...b, id: 'missing', expires_on: null },
    { ...b, id: 'other', data: { outputs: [{ id: 'small', name: 'Yogur 150 g' }] } }, b,
  ], 'one', '2026-12-07').map(x => x.id), ['a']);
});

test('thermal label formats the stored production date without a timezone shift or invented fallback', () => {
  assert.equal(formatProductionLabelDate('2026-12-05'), '05/12/2026');
  assert.equal(formatProductionLabelDate('2027-02-06'), '06/02/2027');
  assert.equal(formatProductionLabelDate('2027-02-30'), null);
  assert.equal(formatProductionLabelDate(undefined), null);
  assert.equal(formatProductionLabelDate('2026-12-05T00:00:00Z'), null);
});

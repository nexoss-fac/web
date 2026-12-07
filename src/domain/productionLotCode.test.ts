import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productionLotCodes } from './productionLotCode.ts';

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

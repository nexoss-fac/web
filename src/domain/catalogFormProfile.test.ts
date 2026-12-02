import assert from 'node:assert/strict';
import test from 'node:test';
import { getCatalogFormProfile, parseCatalogQuantity } from './catalogFormProfile.ts';
import { COMPANY_INDUSTRIES, type IndustryTemplate } from './companyIndustries.ts';

test('all thirteen sectors have a form profile and categories', () => {
  for (const sector of Object.keys(COMPANY_INDUSTRIES) as IndustryTemplate[]) {
    const profile = getCatalogFormProfile(sector);
    assert.ok(profile.variantLabel && profile.defaultVariant && profile.categories.length);
  }
});
test('footwear retains size and integer input step', () => {
  const profile = getCatalogFormProfile('footwear');
  assert.equal(profile.variantLabel, 'Talla del Producto');
  assert.equal(profile.stockStep, '1');
});
test('services retain access to legacy stock without requiring physical stock terminology', () => {
  const profile = getCatalogFormProfile('services');
  assert.equal(profile.variantLabel, 'Modalidad');
  assert.equal(profile.defaultVariant, 'Servicio');
  assert.match(profile.stockLabel, /heredadas/);
});
test('fractional quantities and explicit zero survive conversion', () => {
  assert.equal(parseCatalogQuantity('2.1250'), 2.125);
  assert.equal(parseCatalogQuantity('0', 2), 0);
  assert.equal(parseCatalogQuantity('', 2), 2);
  assert.equal(parseCatalogQuantity('-1'), 0);
  assert.equal(parseCatalogQuantity('Infinity'), 0);
});

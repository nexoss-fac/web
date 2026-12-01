import assert from 'node:assert/strict';
import test from 'node:test';
import { projectCatalogItem } from './universalCatalog.ts';
import { COMPANY_INDUSTRIES, type IndustryTemplate } from './companyIndustries.ts';

const legacy = Object.freeze({ id: 'fixture-1', nombre: 'Fixture', marca: 'Test', talla: '42', sku: 'SKU-1', precio: '12.3400', costo: '1.2345', stock: '2.5000', genero: 'Unisex', es_original: false });

test('preserves identifiers and exact decimal values across every sector', () => {
  for (const sector of Object.keys(COMPANY_INDUSTRIES) as IndustryTemplate[]) {
    const item = projectCatalogItem(legacy, sector);
    assert.equal(item.id, legacy.id);
    assert.equal(item.sku, legacy.sku);
    assert.equal(item.price, legacy.precio);
    assert.equal(item.cost, legacy.costo);
    assert.equal(item.stock, legacy.stock);
    assert.equal(item.variant.value, legacy.talla);
    assert.equal(item.barcode, null);
  }
});

test('footwear retains its specific attributes', () => {
  const item = projectCatalogItem(legacy, 'footwear');
  assert.equal(item.variant.label, 'Talla');
  assert.equal(item.attributes.original, false);
  assert.equal(item.attributes.gender, 'Unisex');
});

test('manufacturing uses presentations and services use modalities', () => {
  const item = projectCatalogItem(legacy, 'food_manufacturing');
  assert.equal(item.variant.label, 'Presentación');
  assert.deepEqual(item.attributes, {});
  const service = projectCatalogItem(legacy, 'services');
  assert.equal(service.variant.label, 'Modalidad');
  assert.equal(service.defaultTracksStock, false);
});

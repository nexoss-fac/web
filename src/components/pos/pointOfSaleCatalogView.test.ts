import assert from 'node:assert/strict';
import test from 'node:test';
import { POINT_OF_SALE_CATALOG_VIEWS, readPointOfSaleCatalogView, writePointOfSaleCatalogView } from './pointOfSaleCatalogView.ts';

function mockStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

test('remembers each of the three Ventas views separately per company on this device', () => {
  const storage = mockStorage();
  assert.equal(readPointOfSaleCatalogView('shoe-demo', storage), 'tarjetas');
  for (const [index, view] of POINT_OF_SALE_CATALOG_VIEWS.entries()) {
    writePointOfSaleCatalogView(`tenant-${index}`, view, storage);
  }
  for (const [index, view] of POINT_OF_SALE_CATALOG_VIEWS.entries()) {
    assert.equal(readPointOfSaleCatalogView(`tenant-${index}`, storage), view);
  }
  storage.setItem('nexoss_purchase_catalog_view:shoe-demo', 'gallery');
  assert.equal(readPointOfSaleCatalogView('shoe-demo', storage), 'tarjetas');
  assert.equal(readPointOfSaleCatalogView('tenant-0', mockStorage()), 'tarjetas');
});

test('missing company, unsupported saved view and unavailable storage degrade to Tarjetas', () => {
  const storage = mockStorage();
  storage.setItem('nexoss:pos:catalog-view:bad', 'old-view');
  assert.equal(readPointOfSaleCatalogView('bad', storage), 'tarjetas');
  writePointOfSaleCatalogView('', 'galeria', storage);
  assert.equal(storage.getItem('nexoss:pos:catalog-view:'), null);
  const blocked = {
    getItem: () => { throw new Error('Storage disabled'); },
    setItem: () => { throw new Error('Storage disabled'); },
  };
  assert.equal(readPointOfSaleCatalogView('demo', blocked), 'tarjetas');
  assert.doesNotThrow(() => writePointOfSaleCatalogView('demo', 'lista', blocked));
});

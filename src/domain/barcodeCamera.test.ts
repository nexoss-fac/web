import assert from 'node:assert/strict';
import test from 'node:test';
import { findProductsByBarcode, observeCameraBarcode, validRegistrationBarcode } from './barcodeCamera.ts';

test('validates the UPC from the product label and rejects invalid check digits', () => {
  assert.equal(validRegistrationBarcode('197968916228'), true);
  assert.equal(validRegistrationBarcode('0197968916228'), true);
  assert.equal(validRegistrationBarcode('197968916229'), false);
  assert.equal(validRegistrationBarcode('NX-A12-ABCDEF00'), false);
});

test('matches UPC and zero-prefixed EAN-13 without changing the stored code', () => {
  const product = { id: 'example', activo: true, codigo_barras: '197968916228' };
  assert.deepEqual(findProductsByBarcode([product], '0197968916228'), [product]);
  assert.equal(product.codigo_barras, '197968916228');
});

test('keeps duplicate exact matches and excludes inactive or partial matches', () => {
  const first = { activo: true, codigo_barras: 'NX1234' };
  const second = { activo: true, codigo_barras: 'nx1234' };
  assert.deepEqual(findProductsByBarcode([first, second, { activo: false, codigo_barras: 'NX1234' }], 'NX1234'), [first, second]);
  assert.deepEqual(findProductsByBarcode([first], 'NX123'), []);
  assert.deepEqual(findProductsByBarcode([first], ''), []);
});

test('requires a fresh repeat in live scans, tolerating only an equivalent UPC encoding', () => {
  const first = observeCameraBarcode(null, 'NX000000304', 100);
  assert.equal(first.confirmed, false);
  assert.equal(observeCameraBarcode(first.next, 'NX$06010304', 330).confirmed, false);
  assert.equal(observeCameraBarcode(first.next, 'NX000000304', 100).confirmed, false);
  assert.equal(observeCameraBarcode(first.next, 'NX000000304', 330).confirmed, true);
  assert.equal(observeCameraBarcode(first.next, 'NX000000304', 2201).confirmed, false);
  const upc = observeCameraBarcode(null, '197621199487', 100);
  assert.equal(observeCameraBarcode(upc.next, '0197621199487', 330).confirmed, true);
});

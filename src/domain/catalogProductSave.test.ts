import assert from 'node:assert/strict';
import test from 'node:test';
import type { ShoeProduct } from '../types.ts';
import { requestCatalogProductSave, requestCatalogBulkSave } from './catalogProductSave.ts';

const product = {
  id: 'fitgurt-demo-150', nombre: 'Yogurt de prueba 150 g', precio: 2, costo: 1, stock: 15,
  imagen: 'data:image/jpeg;base64,AAAA',
} as ShoeProduct;

test('sends the exact photo with the active company and preserves the other product data', async () => {
  const result = await requestCatalogProductSave(product, 'tenant-demo', async (url, init) => {
    assert.equal(url, '/api/products');
    assert.equal(new Headers(init?.headers).get('X-Company-Id'), 'tenant-demo');
    assert.deepEqual(JSON.parse(String(init?.body)), product);
    return Response.json({saved: true, product: {...product, codigo_barras: 'DEMO001'}});
  });
  assert.deepEqual(result, {saved: true, product: {...product, codigo_barras: 'DEMO001'}});
});

test('rejects a server-side save failure so the form can retain the draft', async () => {
  const result = await requestCatalogProductSave(product, 'tenant-demo', async () =>
    Response.json({saved: false, error: 'Fallo de guardado de prueba'}, {status: 503}));
  assert.deepEqual(result, {saved: false, error: 'Fallo de guardado de prueba'});
});

test('does not accept the old photo or an empty successful response as confirmation', async () => {
  for (const mock of [
    {saved: true, product: {...product, imagen: '/old.jpg'}},
    {saved: true, product: {id: product.id}},
    {saved: true, product: {...product, id: 'unrelated-product'}},
    {},
  ]) {
    assert.equal((await requestCatalogProductSave(product, 'tenant-demo', async () => Response.json(mock))).saved, false);
  }
});

test('retains the draft after a network failure', async () => {
  const result = await requestCatalogProductSave(product, 'tenant-demo', async () => { throw new Error('offline'); });
  assert.equal(result.saved, false);
});

test('bulk requires explicit acknowledgement for all variants and scopes request to company', async () => {
  const products = [product, {...product,id:'qa-second'}];
  const result = await requestCatalogBulkSave(products, 'qa-tenant', false, async (url, init) => {
    assert.equal(url,'/api/products/bulk');
    assert.equal(new Headers(init?.headers).get('X-Company-Id'),'qa-tenant');
    assert.deepEqual(JSON.parse(String(init?.body)), {products, replaceExisting:false});
    return Response.json({success:true,count:2,barcodes:[{id:product.id,codigo_barras:'NX01'}]});
  });
  assert.equal(result.saved,true);
});
test('bulk rejects partial or unsuccessful writes without retry', async () => {
  let calls=0;
  for (const [body,status] of [[{success:true,count:0},200],[{success:false,count:2},200],[{success:true,count:2},503]] as const) {
    assert.equal((await requestCatalogBulkSave([product,{...product,id:'qa-second'}],'qa-tenant',false,async()=>{calls++; return Response.json(body,{status});})).saved,false);
  }
  assert.equal((await requestCatalogBulkSave([product],'qa-tenant',false,async()=>{calls++;throw new TypeError('terminated');})).saved,false);
  assert.equal(calls,4);
});

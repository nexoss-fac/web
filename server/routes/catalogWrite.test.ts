import assert from 'node:assert/strict';
import test from 'node:test';
import { validateCatalogWrite } from './catalogWrite.ts';
const product = {id:'fixture',name:'Test',sku:'SKU',price:'12.34',cost:'1.20',stock:'2.5000',kind:'product',unitOfMeasure:'unidad',tracksStock:true};
test('preserves decimal strings and maps legacy fields',()=>{const row=validateCatalogWrite(product,'commerce');assert.equal(row.stock,'2.5000');assert.equal(row.nombre,'Test');});
test('rejects unsupported fields and excess precision',()=>{assert.throws(()=>validateCatalogWrite({...product,attributes:{}},'commerce'));assert.throws(()=>validateCatalogWrite({...product,price:'1.234'},'commerce'));});
test('requires sector-compatible kind and unit',()=>{assert.throws(()=>validateCatalogWrite(product,'services'));assert.throws(()=>validateCatalogWrite({...product,unitOfMeasure:'par'},'footwear'));});
test('services require zero stock',()=>{const service={...product,kind:'service',unitOfMeasure:'servicio',tracksStock:false};assert.throws(()=>validateCatalogWrite(service,'services'));assert.equal(validateCatalogWrite({...service,stock:'0'},'services').stock,'0');});
test('rejects negative, numeric and malformed decimals',()=>{for(const stock of ['-1','1e2',2,'NaN','1.00001'])assert.throws(()=>validateCatalogWrite({...product,stock},'commerce'));});

test('rejects barcodes exceeding physical schema length',()=>{assert.throws(()=>validateCatalogWrite({...product,barcode:'1'.repeat(33)},'commerce'));assert.equal(validateCatalogWrite({...product,barcode:'1'.repeat(32)},'commerce').codigo_barras?.length,32);});

test('manufacturing cost preserves four decimals and rejects extra precision', () => {
  assert.equal(validateCatalogWrite({...product,cost:'1.2345'},'food_manufacturing').costo,'1.2345');
  assert.throws(() => validateCatalogWrite({...product,cost:'1.23456'},'food_manufacturing'));
  assert.throws(() => validateCatalogWrite({...product,price:'1.2345'},'food_manufacturing'));
});

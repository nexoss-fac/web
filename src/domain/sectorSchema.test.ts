import assert from 'node:assert/strict';
import test from 'node:test';
import { COMPANY_INDUSTRIES } from './companyIndustries.ts';
import { getSectorSchema } from './sectorSchema.ts';
import { validateCatalogWrite } from '../../server/routes/catalogWrite.ts';

test('all 13 profiles have a distinct versioned contract compatible with writes', () => {
  const keys = Object.keys(COMPANY_INDUSTRIES);
  assert.equal(keys.length, 13);
  for (const key of keys) {
    const s = getSectorSchema(key);
    assert.equal(s.industry, key);
    assert.equal(s.version, 1);
    assert.ok(s.catalog.categories.length);
    assert.ok(s.workflow.flow.length);
    assert.equal(s.catalog.advancedAttributesWritable, false);
    const row = validateCatalogWrite({id:'fixture',name:'Fixture',sku:'TEST',price:'1.00',cost:'0.00',stock:'0',kind:s.catalog.kind,unitOfMeasure:s.catalog.unitOfMeasure,tracksStock:s.catalog.tracksStock,variant:s.catalog.variantRequired?'42':''},s.industry);
    assert.equal(row.id,'fixture');
  }
});
test('invalid sectors fail closed', () => {
  for (const key of [undefined,null,'unknown','__proto__','constructor',{}]) assert.throws(()=>getSectorSchema(key));
});
test('schema families match existing bootstrap', () => {
  assert.equal(getSectorSchema('health').existingSchemaFamily,'health');
  for(const key of ['manufacturing','food_manufacturing']) assert.equal(getSectorSchema(key).existingSchemaFamily,'manufacturing');
  assert.equal(getSectorSchema('footwear').existingSchemaFamily,'core');
});
test('service-only profiles have no stock and footwear requires size', () => {
  for(const key of ['services','legal','accounting']) assert.equal(getSectorSchema(key).catalog.tracksStock,false);
  assert.equal(getSectorSchema('footwear').catalog.variantRequired,true);
  assert.equal(getSectorSchema('commerce').catalog.variantRequired,false);
});
test('returned metadata cannot mutate subsequent requests', () => {
  const first = getSectorSchema('health');
  first.catalog.categories.push('fixture');
  first.workflow.flow.length=0;
  assert.ok(!getSectorSchema('health').catalog.categories.includes('fixture'));
  assert.ok(getSectorSchema('health').workflow.flow.length);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { APPLY_BATCH, BATCH_SCHEMA, RECTIFY_BATCH, RECIPE_SCHEMA } from './multiPresentationSql.ts';
import { MANUAL_STOCK_SCHEMA } from '../inventory/manualStockAdjustment.ts';

test('rectification restores only overstated inputs once, without changing output, approval or original registration', {skip:!process.env.PGLITE_ENTRY}, async()=>{
  const {PGlite}=await import(pathToFileURL(process.env.PGLITE_ENTRY!).href);
  const db=new PGlite();
  try {
    await db.exec(`CREATE TABLE shoe_products(id text primary key,nombre text NOT NULL,stock numeric(14,4) not null,
      sku text,talla text,marca text,costo numeric(14,4) not null,categoria text,clasificacion_inventario text,updated_at timestamptz);
      INSERT INTO shoe_products (id,nombre,stock,costo,clasificacion_inventario) VALUES
      ('milk','Leche',30,2,'Materia prima'),('water','Agua',100,1,'Materia prima'),('liners','Sellos',150,.1,'Materia prima'),
      ('out-a','Yogur 150 g',0,1,'Productos terminados'),('out-b','Yogur 1 kg',0,2,'Productos terminados');`);
    for(const stmt of [MANUAL_STOCK_SCHEMA,RECIPE_SCHEMA,BATCH_SCHEMA,APPLY_BATCH,RECTIFY_BATCH]) await db.exec(stmt);
    const recipeId='8faa7300-a0b1-42a3-a747-4396801c7d91', id='17578407-5373-4c0d-a4b4-c9a7cebe29c9';
    const operationId='17578407-5373-4c0d-a4b4-c9a7cebe29cb', staleId='17578407-5373-4c0d-a4b4-c9a7cebe29cc';
    const materials=[{id:'milk',quantity:21},{id:'water',quantity:72.8},{id:'liners',quantity:98}];
    const outputs=[{id:'out-a',quantity:93},{id:'out-b',quantity:45}];
    const payload={code:'MP-TEST-1',recipeId,producedOn:'2026-12-21',expiresOn:'2027-02-21',notes:'Original',materials,outputs};
    const rect={reason:'Agua estimada',changes:[{id:'milk',before:21,after:13},{id:'water',before:72.8,after:47.25},{id:'liners',before:98,after:93}]};
    await db.query('INSERT INTO production_multi_recipes (company_id,id,name,data) VALUES ($1,$2,$3,$4)',
      ['fitgurt-test',recipeId,'Receta ficticia',JSON.stringify({materials,outputs})]);
    const apply=async(data:unknown,release=false)=>(await db.query(
      'SELECT nexoss_apply_multi_batch($1,$2,$3,$4,$5,$6,$7) AS batch',
      ['fitgurt-test',id,'actor','actor',null,JSON.stringify(data),release])).rows[0].batch;
    const rectify=async(data=rect,op=operationId,company='fitgurt-test')=>(await db.query(
      'SELECT nexoss_rectify_multi_batch($1,$2,$3,$4,$5) AS batch',
      [company,id,'actor',op,JSON.stringify(data)])).rows[0].batch;
    const stock=async()=>Object.fromEntries((await db.query('SELECT id,stock FROM shoe_products')).rows.map((p:any)=>[p.id,Number(p.stock)]));
    const saved=await apply(payload);
    await assert.rejects(rectify(rect,operationId,'otra-empresa'),/No se encontró/);
    const held=await stock();
    await assert.rejects(rectify({...rect,changes:[...rect.changes,{id:'out-a',before:93,after:90}]}),/No todos/);
    assert.deepEqual(await stock(),held);
    assert.equal((await db.query('SELECT * FROM manual_inventory_adjustments')).rows.length,3);
    const corrected=await rectify();
    assert.equal(corrected.released_at,null);
    assert.equal(corrected.expires_on,saved.expires_on);
    assert.deepEqual(corrected.data.outputs,saved.data.outputs);
    assert.deepEqual(corrected.request,saved.request);
    assert.equal(corrected.data.materialCostUsd,82.55);
    assert.deepEqual(await stock(),{milk:17,water:52.75,liners:57,'out-a':0,'out-b':0});
    assert.equal((await rectify()).data.rectifications.length,1);
    await assert.rejects(rectify(rect,staleId),/consumo cambió/);
    await assert.rejects(rectify({...rect,reason:'otro'},operationId),/no coincide/);
    assert.equal((await db.query('SELECT * FROM manual_inventory_adjustments')).rows.length,6);
    await apply({reference:'Revisión técnica de prueba',expiresOn:'2090-02-21'},true);
    await assert.rejects(rectify(rect,staleId),/Solo se rectifican lotes retenidos/);
  } finally {await db.close();}
});

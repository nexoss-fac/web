import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { APPLY_BATCH, BATCH_SCHEMA, RECIPE_SCHEMA } from './multiPresentationSql.ts';
import { MANUAL_STOCK_SCHEMA } from '../inventory/manualStockAdjustment.ts';
import { parseMultiPresentation } from './multiPresentationRoutes.ts';

const materials=[{id:'cups',quantity:54},{id:'milk',quantity:21},{id:'liners',quantity:54},{id:'containers',quantity:86}];
const outputs=[{id:'yogurt-kg',quantity:86},{id:'yogurt-150',quantity:54}];

test('requires distinct inventory inputs and whole units for two different presentations',()=>{
  assert.ok(parseMultiPresentation({materials,outputs}));
  assert.equal(parseMultiPresentation({materials:[...materials,materials[0]],outputs}),null);
  assert.equal(parseMultiPresentation({materials,outputs:[outputs[0]]}),null);
  assert.equal(parseMultiPresentation({materials,outputs:[outputs[0],{...outputs[1],quantity:0.5}]}),null);
  assert.equal(parseMultiPresentation({materials,outputs:[outputs[0],materials[0]]}),null);
});

test('PostgreSQL: actual consumption, atomic rollback, tenant scope, hold and separate idempotent release',
  {skip:!process.env.PGLITE_ENTRY},async()=>{
  const {PGlite}=await import(pathToFileURL(process.env.PGLITE_ENTRY!).href);
  const db=new PGlite();
  try {
    await db.exec(`CREATE TABLE shoe_products(id text primary key,nombre text NOT NULL,stock numeric(14,4) not null,
      sku text,talla text,marca text,costo numeric(14,4) not null,categoria text,clasificacion_inventario text,updated_at timestamptz);
      INSERT INTO shoe_products (id,nombre,stock,costo,clasificacion_inventario) VALUES
      ('cups','Vaso de 150 g',152,0.1461,'Materia prima'),('milk','Leche de 900 g',21,2,'Materia prima'),
      ('liners','Liner',500,0.03,'Materia prima'),('containers','Envase de 1 kg',100,0.65,'Materia prima'),
      ('yogurt-kg','Yogur 1 kg',100,2,'Productos terminados'),('yogurt-150','Yogur 150 g',0,0.4,'Productos terminados');`);
    for(const stmt of [MANUAL_STOCK_SCHEMA,RECIPE_SCHEMA,BATCH_SCHEMA,APPLY_BATCH]) await db.exec(stmt);
    const recipeId='8faa7300-a0b1-42a3-a747-4396801c7d91', id='17578407-5373-4c0d-a4b4-c9a7cebe29c9';
    const id2='17578407-5373-4c0d-a4b4-c9a7cebe29cb';
    await db.query('INSERT INTO production_multi_recipes (company_id,id,name,data) VALUES ($1,$2,$3,$4)',
      ['fitgurt-test',recipeId,'Receta ficticia',JSON.stringify({materials:materials.map(x=>({...x,quantity:1})),outputs})]);
    const payload={code:'MP-TEST-1',recipeId,producedOn:'2026-12-05',expiresOn:'',notes:'lote histórico de prueba',materials,outputs};
    const apply=async(data:unknown,release=false,company='fitgurt-test',batchId=id)=>
      (await db.query('SELECT nexoss_apply_multi_batch($1,$2,$3,$4,$5,$6,$7) AS batch',
        [company,batchId,'actor-test','actor-test',null,JSON.stringify(data),release])).rows[0].batch;
    const stock=async()=>Object.fromEntries((await db.query('SELECT id,stock FROM shoe_products')).rows.map((p:any)=>[p.id,Number(p.stock)]));
    await assert.rejects(apply(payload,false,'another-test'),/receta en esta empresa/);
    await assert.rejects(apply({...payload,outputs:[outputs[0],{id:'otra',quantity:54}]}),/deben coincidir/);
    await assert.rejects(apply({...payload,materials:materials.map(m=>m.id==='milk'?{...m,quantity:22}:m)}),/Existencia insuficiente/);
    assert.deepEqual(await stock(),{cups:152,milk:21,liners:500,containers:100,'yogurt-kg':100,'yogurt-150':0});
    assert.equal((await db.query('SELECT * FROM manual_inventory_adjustments')).rows.length,0);
    const saved=await apply(payload);
    assert.equal(saved.produced_on,'2026-12-05');
    assert.equal(saved.released_at,null);
    assert.equal(saved.data.outputs.length,2);
    assert.equal(saved.data.materials.find((x:any)=>x.id==='cups').quantity,54);
    assert.equal((await apply(payload)).id,saved.id);
    await assert.rejects(apply({...payload,notes:'conflicto'}),/no coincide/);
    await assert.rejects(apply(payload,false,'fitgurt-test',id2),/ya está registrado/);
    const held={cups:98,milk:0,liners:446,containers:14,'yogurt-kg':100,'yogurt-150':0};
    assert.deepEqual(await stock(),held);
    const moves=await db.query("SELECT * FROM manual_inventory_adjustments WHERE movement->>'tipo'='consumo_produccion'");
    assert.equal(moves.rows.length,4);
    await assert.rejects(apply({reference:'Informe QA-1',expiresOn:'2025-01-01'},true),/vencimiento vigente/);
    assert.deepEqual(await stock(),held);
    const approval={reference:'Informe QA-1',expiresOn:'2090-12-20'};
    assert.ok((await apply(approval,true)).released_at);
    assert.ok((await apply(approval,true)).released_at);
    assert.deepEqual(await stock(),{...held,'yogurt-kg':186,'yogurt-150':54});
    assert.equal((await db.query('SELECT * FROM manual_inventory_adjustments')).rows.length,6);
  } finally {await db.close();}
});

test('HTTP: saves the recipe before any discount and only an owner can release',
  {skip:!process.env.PGLITE_ENTRY},async()=>{
  const {PGlite}=await import(pathToFileURL(process.env.PGLITE_ENTRY!).href);
  const {default:express}=await import('express');

  const {registerMultiPresentationRoutes}=await import('./multiPresentationRoutes.ts');
  const {tenantStorageContext}=await import('../multiempresa/companyAccess.ts');
  const db=new PGlite();
  const app=express(); app.use(express.json());
  app.use((req,_res,next)=>{
    const role=req.get('test-role') as 'owner'|'admin'|'cashier'||'owner';
    const companyId=req.get('test-company')||'fitgurt-test';
    tenantStorageContext.run({companyId,role,uid:'user-test',
      industryTemplate:req.get('test-industry')==='footwear'?'footwear':'food_manufacturing'},next);
  });
  const sql:any=async(parts:TemplateStringsArray,...values:unknown[])=>{
    const query=parts.reduce((s,p,i)=>s+(i?'$'+i:'')+p,'');
    return (await db.query(query,values)).rows;
  };
  sql.query=async(stmt:string)=>db.exec(stmt);
  registerMultiPresentationRoutes(app,{sql:()=>sql,init:async()=>{},rate:async()=>null});
  const server=app.listen(0,'127.0.0.1');
  try{
    await db.exec(`CREATE TABLE shoe_products(id text primary key,nombre text NOT NULL,stock numeric(14,4) not null,
      sku text,talla text,marca text,costo numeric(14,4) not null,categoria text,clasificacion_inventario text,updated_at timestamptz);
      INSERT INTO shoe_products (id,nombre,stock,costo,clasificacion_inventario) VALUES
      ('cups','Vaso de 150 g',152,0.1461,'Materia prima'),
      ('yogurt-kg','Yogur 1 kg',100,2,'Productos terminados'),('yogurt-150','Yogur 150 g',0,0.4,'Productos terminados');`);
    await db.exec(MANUAL_STOCK_SCHEMA);
    if (!server.listening) await new Promise<void>(resolve=>server.once('listening',resolve));
    const address=server.address() as {port:number};
    const call=(path:string,body?:unknown,headers:Record<string,string>={})=>fetch(
      `http://127.0.0.1:${address.port}/api/production/multi-presentation${path}`,
      body===undefined?{headers}:{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const recipe={id:'8faa7300-a0b1-42a3-a747-4396801c7d91',name:'Receta ficticia',materials:[materials[0]],outputs};
    assert.equal((await call('/recipes',recipe,{'test-role':'cashier'})).status,403);
    assert.equal((await call('/recipes',recipe,{'test-industry':'footwear'})).status,403);
    const response=await call('/recipes',recipe);
    assert.equal(response.status,201,await response.text());
    assert.equal((await db.query("SELECT stock FROM shoe_products WHERE id='cups'")).rows[0].stock,'152.0000');
    const id='17578407-5373-4c0d-a4b4-c9a7cebe29c9';
    const batch={...recipe,id,code:'MP-TEST-1',recipeId:recipe.id,producedOn:'2026-01-01',expiresOn:''};
    const r=await call('/batches',batch);
    assert.equal(r.status,201,await r.text());
    assert.equal((await db.query("SELECT stock FROM shoe_products WHERE id='cups'")).rows[0].stock,'98.0000');
    const {recipes,batches}=await (await call('',undefined,{'test-company':'other'})).json();
    assert.deepEqual({recipes,batches},{recipes:[],batches:[]});
    const rect='/batches/'+id+'/rectify-consumption';
    const correction={operationId:'17578407-5373-4c0d-a4b4-c9a7cebe29cb',reason:'Conteo de prueba',changes:[{id:'cups',before:54,after:51}]};
    assert.equal((await call(rect,correction,{'test-role':'admin'})).status,403);
    assert.equal((await call(rect,correction,{'test-industry':'footwear'})).status,403);
    assert.equal((await call(rect,correction,{'test-company':'other'})).status,409);
    assert.equal((await call(rect,{...correction,changes:[{id:'cups',before:54,after:56}]})).status,400);
    const corrected=await call(rect,correction);
    assert.equal(corrected.status,200,await corrected.text());
    assert.equal((await call(rect,correction)).status,200);
    assert.equal((await db.query("SELECT stock FROM shoe_products WHERE id='cups'")).rows[0].stock,'101.0000');
    const rel='/batches/'+id+'/release';
    assert.equal((await call(rel,{reference:'review',expiresOn:'2090-01-01',technicalApproval:true},{'test-role':'admin'})).status,403);
    assert.equal((await call(rel,{reference:'review',expiresOn:'2090-01-01'})).status,400);
    assert.equal((await call(rel,{reference:'review',expiresOn:'2090-01-01',technicalApproval:true})).status,200);
  } finally {server.close();await db.close();}
});

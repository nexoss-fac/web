import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import express from 'express';
import { registerMakdCreditRoutes,parseMakdPayment } from '../routes/makdCreditRoutes.ts';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';

const valid=()=>({requestId:randomUUID(),amount:'10,50',currency:'USD',method:'Efectivo'});
test('normalizes money, rejects unclear conversion and missing transfer reference',()=>{
  assert.equal(parseMakdPayment(valid())?.amount,'10.50');
  assert.equal(parseMakdPayment({...valid(),currency:'Bs',rate:'200,3750'})?.rate,'200.3750');
  for(const body of [{amount:'1e2'},{amount:'1,000.50'},{amount:'0'},{currency:'Bs',rate:''},{method:'Transferencia'}]){
    assert.equal(parseMakdPayment({...valid(),...body}),null);
  }
  assert.equal(parseMakdPayment({...valid(),method:'Transferencia',reference:'ABC-001'})?.reference,'ABC-001');
});

const url=process.env.CONTROL_PLANE_TEST_DATABASE_URL;
test('isolated MAKD Credit entry point: legacy payments, partial, replay, last cent and rejected sales', {skip:!url}, async()=>{
  const base=new URL(url!);
  assert.ok(['localhost','127.0.0.1'].includes(base.hostname) && base.pathname==='/nexoss_test','Integration may only run on the local CI test database.');
  const admin=new pg.Client({connectionString:url});
  const db='makd_credit_'+randomUUID().replace(/-/g,'');
  await admin.connect();
  let pool: pg.Pool|undefined;
  let stop:(()=>Promise<void>)|undefined;
  try {
    await admin.query(`CREATE DATABASE ${db}`);
    base.pathname='/'+db;
    pool=new pg.Pool({connectionString:base.href});
    await pool.query(`CREATE TABLE sales_transactions (
      id varchar(64) PRIMARY KEY, numero_factura text, cliente_nombre text,cliente_apellido text,fecha timestamptz DEFAULT now(),
      total_usd numeric(12,2), pagos jsonb, condicion_pago text, estado text
    )`);
    for(const row of [
      ['qa-1','QA-101','Cliente','Ficticio',100,'[{"monto_equivalente_usd":10}]','credito','completada'],
      ['cash','QA-102','Cliente','Ficticio',100,'[]','contado','completada'],
      ['void','QA-103','Cliente','Ficticio',100,'[]','credito','anulada'],
      ['financed','QA-104','Cliente','Ficticio',100,'[{"cuenta":"Cashea","monto_equivalente_usd":100}]','credito','completada'],
      ['racing','QA-105','Cliente','Ficticio',10,'[]','credito','completada'],
    ]) await pool.query('INSERT INTO sales_transactions(id,numero_factura,cliente_nombre,cliente_apellido,total_usd,pagos,condicion_pago,estado) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',row);
    const sql=Object.assign(
      async(q:TemplateStringsArray,...values:unknown[])=> (await pool!.query(q.reduce((s,t,i)=>s+(i?'$'+i:'')+t,''),values)).rows,
      {query:(statement:string)=>pool!.query(statement)}
    );
    const app=express(); app.use(express.json());
    const MAKD='test-makd';
    app.use((req,_res,next)=>tenantStorageContext.run({
      companyId:req.get('x-test-company')||MAKD,uid:'user-qa',role:req.get('x-test-cashier')?'cashier':'owner',industryTemplate:'footwear'
    },next));
    registerMakdCreditRoutes(app,{getNeonSql:()=>sql,companyId:()=>MAKD});
    const server=app.listen(0,'127.0.0.1');
    stop=()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
    await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
    const origin='http://127.0.0.1:'+((server.address() as {port:number}).port)+'/api/sales/credits';
    const list=async(suffix='')=>(await fetch(origin+suffix)).json() as Promise<{rows:any[];more:boolean}>;
    const pay=(id:string,data:unknown,headers:Record<string,string>={})=>fetch(origin+'/'+id+'/payments',{method:'POST',
      headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
    assert.equal((await fetch(origin,{headers:{'x-test-company':'other'}})).status,403);
    assert.equal((await pay('qa-1',valid(),{'x-test-cashier':'1'})).status,403);
    assert.equal((await pay('qa-1',valid(),{'x-test-company':'other'})).status,403);
    assert.equal((await list('?q=QA-101')).rows[0].balance,'90.00');
    assert.equal((await list()).rows.length,2);
    const partial={...valid(),currency:'Bs',amount:'2021',rate:'200',method:'Transferencia',reference:'QA-REF'};
    let res=await pay('qa-1',partial); assert.equal(res.status,201); assert.equal((await res.json() as any).remaining,79.89);
    res=await pay('qa-1',partial);assert.equal(res.status,200);assert.equal((await res.json() as any).duplicate,true);
    assert.equal((await pay('qa-1',{...partial,requestId:randomUUID()})).status,409);
    assert.equal((await pay('qa-1',{...partial,amount:'1'})).status,409);
    assert.equal((await pay('qa-1',{...valid(),amount:'79.90'})).status,409);
    for(const id of ['cash','void','financed','other-company-id'])assert.equal((await pay(id,valid())).status,409);
    res=await pay('qa-1',{...valid(),amount:'79.89'}); assert.equal(res.status,201); assert.equal((await res.json() as any).remaining,0);
    assert.equal((await list('?status=paid')).rows[0].invoice,'QA-101');
    assert.equal((await list('/qa-1/payments')).rows.length,2);
    const parallel=await Promise.all([pay('racing',{...valid(),amount:'6'}),pay('racing',{...valid(),amount:'6'})]);
    assert.deepEqual(parallel.map(r=>r.status).sort(),[201,409]);
    await assert.rejects(pool.query("UPDATE sales_transactions SET estado='anulada' WHERE id='qa-1'"),/registra abonos/);
    const final=await pool.query("SELECT total_usd,pagos FROM sales_transactions WHERE id='qa-1'");
    assert.equal(final.rows[0].total_usd,'100.00');
    assert.equal(final.rows[0].pagos.length,1);
  } finally{
    await stop?.();await pool?.end();await admin.query(`DROP DATABASE IF EXISTS ${db}`);await admin.end();
  }
});

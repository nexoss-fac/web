import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import express from 'express';
import { registerMakdCreditRoutes,parseMakdPayment } from '../routes/makdCreditRoutes.ts';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';
import { registerCommercialCreditOverview } from '../routes/commercialCreditOverview.ts';
import { initializeClinicBilling,registerClinicBillingRoutes } from '../routes/clinicBillingRoutes.ts';
import { CLINIC_BILLING } from '../../src/domain/clinicBilling.ts';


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
      {query:async(statement:string,params?:unknown[])=>(await pool!.query(statement,params)).rows}
    );
    const app=express(); app.use(express.json());
    const MAKD='test-makd';
    app.use((req,_res,next)=>{
      const clinic=req.get('x-test-clinic');
      const tenant={
        companyId:clinic||req.get('x-test-company')||MAKD,uid:'user-qa',
        role:req.get('x-test-cashier')?'cashier' as const:'owner' as const,
        industryTemplate:clinic?'health' as const:'footwear' as const,connectionString:'test-only'
      };
      Object.assign(req,{tenant});
      tenantStorageContext.run(tenant,next);
    });
    const isolatedSql=()=>tenantStorageContext.getStore()?.companyId==='other'?null:sql;
    registerCommercialCreditOverview(app,isolatedSql);
    registerMakdCreditRoutes(app,{getNeonSql:isolatedSql,companyId:()=>MAKD});
    const clinicSql=sql as unknown as NonNullable<ReturnType<Parameters<typeof registerClinicBillingRoutes>[1]['getNeonSql']>>;
    await pool.query('CREATE TABLE health_patients (id varchar(64) PRIMARY KEY,first_name text,last_name text,national_id text)');
    await initializeClinicBilling(clinicSql);
    await pool.query("INSERT INTO health_patients VALUES ('fict-a','Paciente','Alfa','TEST-A'),('fict-b','Paciente','Beta','TEST-B')");
    for(const row of [
      ['clinic-a',randomUUID(),'fict-a',3500,1000,'CL-001'],
      ['clinic-a',randomUUID(),'fict-a',2000,2000,'CL-002'],
      ['clinic-b',randomUUID(),'fict-b',4000,0,'CL-003'],
    ])await pool.query("INSERT INTO health_billing_charges(company_id,id,patient_id,author_id,lines,currency,total_cents,paid_cents,bill_number,billed_at) VALUES ($1,$2,$3,'user-qa','[]','USD',$4,$5,$6,now())",row);
    registerClinicBillingRoutes(app,{getNeonSql:()=>clinicSql,initDatabaseSchema:async()=>{}});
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
    const commercial=origin+'-overview';
    const before=await (await fetch(commercial+'?q=QA-101')).json() as {rows:any[]};
    assert.equal(before.rows[0].balance,'90.00');
    const beforeSchema=await pool.query("SELECT to_regclass('public.nexoss_vat_retentions_received') AS tab");
    assert.equal(beforeSchema.rows[0].tab,null);
    await pool.query('CREATE TABLE nexoss_vat_retentions_received(sale_id text,amount_usd numeric(12,2))');
    await pool.query("INSERT INTO nexoss_vat_retentions_received VALUES ('qa-1',4)");
    const after=await (await fetch(commercial+'?q=QA-101')).json() as {rows:any[]};
    assert.equal(after.rows[0].balance,'86.00');assert.equal(after.rows[0].retained,'4.00');
    assert.equal((await fetch(commercial,{headers:{'x-test-company':'other'}})).status,503);
    assert.equal((await fetch(commercial,{headers:{'x-test-clinic':'clinic-a'}})).status,403);
    const clinic=origin.replace('/api/sales/credits',CLINIC_BILLING)+'/queue?state=issued';
    const ca={headers:{'x-test-clinic':'clinic-a','x-test-cashier':'1'}};
    assert.deepEqual((await (await fetch(clinic+'&q=Alfa&balance=open',ca)).json() as {charges:any[]}).charges.map(x=>x.bill_number),['CL-001']);
    assert.deepEqual((await (await fetch(clinic+'&balance=paid',ca)).json() as {charges:any[]}).charges.map(x=>x.bill_number),['CL-002']);
    assert.deepEqual((await (await fetch(clinic+'&q=Beta',ca)).json() as {charges:any[]}).charges,[]);
    assert.deepEqual((await (await fetch(clinic+'&q=CL-003',{headers:{'x-test-clinic':'clinic-b'}})).json() as {charges:any[]}).charges.map(x=>x.bill_number),['CL-003']);
    const lexx=origin.replace('/api/sales/credits',CLINIC_BILLING)+'/lexx';
    assert.equal((await fetch(lexx+'?q=Alfa',ca)).status,403);
    const ownerA={headers:{'x-test-clinic':'clinic-a'}};
    assert.deepEqual((await (await fetch(lexx+'?q=CL-003',ownerA)).json() as {rows:any[]}).rows,[]);
    const clinicalRows=(await (await fetch(lexx+'?q=CL-001',ownerA)).json() as {rows:any[]}).rows;
    assert.equal(clinicalRows.length,1);assert.equal(Number(clinicalRows[0].balance),25);
    assert.deepEqual(Object.keys(clinicalRows[0]).sort(),['balance','currency','customer','id','invoice','paid']);
    await pool.query('DROP TABLE nexoss_vat_retentions_received');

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

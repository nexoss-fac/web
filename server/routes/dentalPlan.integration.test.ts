import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import express from 'express';
import type {Server} from 'node:http';
import {initializeClinicBilling,registerClinicBillingRoutes} from './clinicBillingRoutes.ts';
import {dispatchDentalPlan,initializeDentalPlan,readDentalPlan,saveDentalPlan} from './dentalPlanStore.ts';
import {blankPlan,type DentalPlan} from '../../src/domain/dentalPlan.ts';

const connectionString=process.env.CONTROL_PLANE_TEST_DATABASE_URL?.trim();
test('plan versionado: los envíos son atómicos, no se duplican y no cruzan empresas', {skip:!connectionString}, async()=>{
 const schema='dental_plan_'+randomUUID().replaceAll('-','');
 const admin=new Pool({connectionString,connectionTimeoutMillis:5000});
 const pool=new Pool({connectionString,max:4,connectionTimeoutMillis:5000,options:'-c search_path='+schema});
 const sql=(async (pieces:TemplateStringsArray,...params:unknown[])=>{
  const query=pieces.reduce((text,part,i)=>text+(i?'$'+i:'')+part,'');
  return (await pool.query(query,params)).rows;
 }) as unknown as Parameters<typeof initializeDentalPlan>[0];
 let server:Server|undefined;
 try{
  await admin.query('CREATE SCHEMA '+schema);
  await pool.query("CREATE TABLE health_patients (id varchar(64) PRIMARY KEY, first_name text, last_name text, national_id text); INSERT INTO health_patients VALUES ('p1','Paciente','Ficticio','DEMO'),('p2','Otro','Ficticio','DEMO2')");
  await initializeClinicBilling(sql);
  await initializeDentalPlan(sql); await initializeDentalPlan(sql);
  const first=randomUUID(), second=randomUUID();
  const plan:DentalPlan={...blankPlan(),validUntil:'2099-12-31',clarification:'Observación secreta',rows:[
   {id:first,stage:1,zone:'Pieza privada 11',service:'Tratamiento A',status:'accepted',price:'12.55'},
   {id:second,stage:2,zone:'Pieza privada 21',service:'Tratamiento B',status:'accepted',price:'22,80'},
  ]};
  const author={fullName:'Perfil de prueba',professionalTitle:'Odontóloga',specialty:'Odontología',mpps:'X',cmeb:'Y'};
  assert.equal(await saveDentalPlan(sql,'A','no-existe',0,plan,'doctor',author),null);
  assert.ok(await saveDentalPlan(sql,'A','p1',0,plan,'doctor',author));
  assert.equal((await readDentalPlan(sql,'B','p1'))?.record,null);
  assert.equal((await readDentalPlan(sql,'A','p2'))?.record,null);
  assert.equal(await dispatchDentalPlan(sql,'B','p1',1,[first],'doctor'),null);
  const [left,right]=await Promise.all([dispatchDentalPlan(sql,'A','p1',1,[first],'doctor'),dispatchDentalPlan(sql,'A','p1',1,[first],'doctor')]);
  assert.equal([left,right].filter(Boolean).length,1);
  assert.equal(await dispatchDentalPlan(sql,'A','p1',2,[first],'doctor'),null);
  assert.equal(await saveDentalPlan(sql,'A','p1',2,{...plan,rows:plan.rows.slice(1)},'doctor',author),null);
  assert.ok(await dispatchDentalPlan(sql,'A','p1',2,[second],'doctor'));
  const {rows:charges}=await pool.query('SELECT lines,total_cents,billed_at FROM health_billing_charges ORDER BY total_cents');
  assert.deepEqual(charges.map(({total_cents})=>total_cents),[1255,2280]);
  assert.ok(charges.every(x=>x.billed_at===null));
  assert.doesNotMatch(JSON.stringify(charges),/privada|secreta|Pieza/);
  assert.equal((await readDentalPlan(sql,'A','p1',1))?.record?.plan.rows[0].zone,'Pieza privada 11');
  assert.equal((await readDentalPlan(sql,'A','p1'))?.sent.length,2);
  const app=express();
  app.use(express.json());
  app.use((req,_res,next)=>{Object.assign(req,{tenant:{companyId:req.header('x-test-company')||'A',uid:req.header('x-test-role')||'cashier',role:req.header('x-test-role')||'cashier',industryTemplate:'health'}});next()});
  registerClinicBillingRoutes(app,{getNeonSql:()=>sql,initDatabaseSchema:async()=>{}});
  const http=app.listen(0,'127.0.0.1');
  server=http;
  await new Promise<void>((resolve,reject)=>{http.once('listening',resolve);http.once('error',reject)});
  const address=http.address();assert.ok(address&&typeof address==='object');
  const url='http://127.0.0.1:'+address.port+'/api/health/billing';
  const call=async(path:string,body?:object,role='cashier',company='A')=>{
   const r=await fetch(url+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-test-role':role,'x-test-company':company},body:body?JSON.stringify(body):undefined});
   return {status:r.status,data:await r.json()};
  };
  const pend=await call('/queue');assert.equal(pend.status,200);assert.equal(pend.data.charges.length,2);
  assert.doesNotMatch(JSON.stringify(pend.data),/privada|secreta|Pieza/);
  assert.equal((await call('/queue',undefined,'doctor')).status,403);
  assert.equal((await call('/queue',undefined,'cashier','B')).data.charges.length,0);
  const id=pend.data.charges.find(c=>c.total_cents===1255).id;
  const secondCharge=pend.data.charges.find(c=>c.total_cents===2280).id;
  const root='/charges/'+id;
  assert.equal((await call(root+'/receipts',{amount:'1',method:'Efectivo',requestId:randomUUID()})).status,409);
  const issues=await Promise.all([call(root+'/issue',{fiscalReference:'DEMO-EXT'}),call(root+'/issue',{fiscalReference:'DEMO-EXT'})]);
  assert.equal(issues.find(x=>x.status===201)?.data.billNumber,'CL-000001');
  assert.deepEqual(issues.map(x=>x.status).sort(),[201,409]);
  assert.equal((await call('/charges/'+secondCharge+'/issue',{fiscalReference:'demo-ext'})).status,409);
  const issued2=await call('/charges/'+secondCharge+'/issue',{});
  assert.equal(issued2.data.billNumber,'CL-000002');
  const partial={amount:'5,30',method:'Efectivo',requestId:randomUUID()};
  assert.deepEqual((await Promise.all([call(root+'/receipts',partial),call(root+'/receipts',partial)])).map(x=>x.status).sort(),[200,201]);
  assert.equal((await call(root+'/receipts',{...partial,amount:'5,31'})).status,409);
  assert.equal((await call(root+'/receipts',{amount:'7,26',method:'Efectivo',requestId:randomUUID()})).status,409);
  const remaining={amount:'7,25',method:'Efectivo',requestId:randomUUID()};
  assert.equal((await call(root+'/receipts',remaining)).status,201);
  assert.equal((await call(root+'/receipts',remaining)).status,200);
  const account=(await call('/queue?state=issued')).data.charges.find(c=>c.id===id);
  assert.equal(account.total_cents-account.paid_cents,0);
  assert.equal((await call(root+'/receipts')).data.receipts.length,2);

 }finally{
  if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
  await pool.end();await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await admin.end();
 }
});

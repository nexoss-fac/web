import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Server} from 'node:http';
import {test} from 'node:test';
import express from 'express';
import pg from 'pg';
import {initializeClinicBilling,registerClinicBillingRoutes} from './clinicBillingRoutes.ts';

const database=process.env.CONTROL_PLANE_TEST_DATABASE_URL;
test('Honorarios: base por profesional, abonos parciales, regla fija y permisos en PostgreSQL',{skip:!database},async()=>{
 const schema='fees_'+randomUUID().replaceAll('-','');
 const pool=new pg.Pool({connectionString:database,options:'-c search_path='+schema});
 const sql=(strings:TemplateStringsArray,...values:unknown[])=>pool.query(strings.reduce((acc,s,i)=>i?acc+'$'+i+s:s,''),values).then(r=>r.rows);
 let server:Server|undefined;
 try{
  await pool.query('CREATE SCHEMA '+schema);
  await pool.query(`CREATE TABLE health_patients(id varchar(64) PRIMARY KEY,first_name text,last_name text,national_id text);
    INSERT INTO health_patients VALUES ('p1','Persona','Ficticia','V-1');
    CREATE TABLE health_professional_profiles(company_id varchar(64),user_id varchar(128),full_name varchar(185),PRIMARY KEY(company_id,user_id));
    INSERT INTO health_professional_profiles VALUES ('a','d1','Profesional Uno'),('a','d2','Profesional Dos'),('b','dx','Profesional Externo');`);
  await initializeClinicBilling(sql as any);
  const app=express();
  app.use(express.json(),(req,_res,next)=>{Object.assign(req,{tenant:{companyId:String(req.headers['x-test-company']||'a'),industryTemplate:'health',role:String(req.headers['x-test-role']||'owner'),uid:'test'}});next();});
  registerClinicBillingRoutes(app,{getNeonSql:()=>sql as any,initDatabaseSchema:async()=>{}});
  server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const root='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/health/billing';
  const req=(path:string,role='owner',company='a',body?:object,method='GET')=>fetch(root+path,{method,headers:{'Content-Type':'application/json','X-Test-Role':role,'X-Test-Company':company},body:body?JSON.stringify(body):undefined});
  const set=(professionalId:string,basis:string,role='owner',company='a',rateBps=3000)=>req('/professional-fees/settings',role,company,{professionalId,basis,rateBps},'PUT');
  assert.equal((await set('d1','other')).status,400);
  assert.equal((await set('d1','collected','cashier')).status,403);
  assert.equal((await set('dx','collected')).status,404);
  assert.equal((await set('d1','collected')).status,200);
  assert.equal((await set('d2','invoiced')).status,200);
  assert.equal((await set('dx','collected','owner','b',2000)).status,200);
  const opts=await (await req('/fee-professional-options','cashier')).json();
  assert.deepEqual(opts.professionals.map((p:{id:string})=>p.id),['d2','d1']);
  const ids=[randomUUID(),randomUUID(),randomUUID()];
  for(let i=0;i<ids.length;i++)await pool.query("INSERT INTO health_billing_charges(company_id,id,patient_id,author_id,lines,currency,total_cents) VALUES($1,$2,'p1','draft','[]','USD',10000)",[i===2?'b':'a',ids[i]]);
  assert.equal((await req('/charges/'+ids[0]+'/issue','cashier','a',{professionalId:'dx'},'POST')).status,409);
  for(let i=0;i<ids.length;i++){
   const company=i===2?'b':'a', professionalId=['d1','d2','dx'][i];
   assert.equal((await req('/charges/'+ids[i]+'/issue','cashier',company,{professionalId},'POST')).status,201);
   assert.equal((await req('/charges/'+ids[i]+'/receipts','cashier',company,{amount:'40.00',method:'Efectivo',requestId:randomUUID()},'POST')).status,201);
  }
  assert.equal((await set('d1','invoiced','owner','a',9900)).status,200);
  const d=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const path='/professional-fees/report?from='+d+'&to='+d;
  assert.equal((await req(path,'cashier')).status,403);
  assert.equal((await req(path,'doctor')).status,403);
  const response=await req(path);
  assert.equal(response.status,200);
  const {rows}=await response.json();
  assert.deepEqual(rows.map((r:{professional_id:string;earned:string;collected:string;basis:string})=>[r.professional_id,Number(r.earned),Number(r.collected),r.basis]),
   [['d2',3000,4000,'invoiced'],['d1',1200,4000,'collected']]);
  const foreign=await (await req(path,'owner','b')).json();
  assert.equal(foreign.rows.length,1);assert.equal(Number(foreign.rows[0].earned),800);
  assert.equal((await req('/charges/'+ids[0]+'/receipts','cashier','a',{amount:'60.00',method:'Efectivo',requestId:randomUUID()},'POST')).status,201);
  const closed=await (await req(path)).json();
  assert.equal(Number(closed.rows.find((x:{professional_id:string})=>x.professional_id==='d1').earned),3000);
 }finally{
  if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
  await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await pool.end();
 }
});
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import pg from 'pg';
import { initializeClinicBilling, registerClinicBillingRoutes } from './clinicBillingRoutes.ts';

const database=process.env.CONTROL_PLANE_TEST_DATABASE_URL;
test('Recepción: PostgreSQL serializa dos cajas y no duplica abonos históricos',{skip:!database},async()=>{
 const schema='reception_'+randomUUID().replaceAll('-','');
 const pool=new pg.Pool({connectionString:database,options:'-c search_path='+schema});
 const company='clinic-test-only';
 const old=process.env.NEXOSS_UNIFIED_RECEPTION_COMPANY_ID;
 process.env.NEXOSS_UNIFIED_RECEPTION_COMPANY_ID=company;
 let server:Server|undefined;
 const compose=(parts:TemplateStringsArray,...values:unknown[])=>({
  text:parts.map((s,i)=>i?s:'').reduce<string>((out,s,i)=>i?out+'$'+i+s:parts[0],''),
  values,
 });
 const sql=Object.assign((parts:TemplateStringsArray,...values:unknown[])=>{
  const query=compose(parts,...values);
  return {query,then:(success:(rows:unknown[])=>unknown,error:(e:unknown)=>unknown)=>pool.query(query).then(r=>r.rows).then(success,error)};
 },{transaction:async(queries:{query:ReturnType<typeof compose>}[],opts:{isolationLevel:string})=>{
  assert.equal(opts.isolationLevel,'ReadCommitted');
  const client=await pool.connect();
  try{
   await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
   const results=[];
   for(const {query} of queries)results.push((await client.query(query)).rows);
   await client.query('COMMIT'); return results;
  }catch(e){await client.query('ROLLBACK');throw e;}
  finally{client.release();}
 }});
 try{
  await pool.query('CREATE SCHEMA '+schema);
  await pool.query(`CREATE TABLE health_patients(id varchar(64) PRIMARY KEY, first_name text,last_name text,national_id text);
    CREATE TABLE health_payments(id varchar(64) PRIMARY KEY,patient_id varchar(64) REFERENCES health_patients(id),amount numeric(14,2),currency varchar(3),method text,status text,sale_id varchar(64),invoice_number text, created_at timestamptz DEFAULT now(),paid_at timestamptz);
    CREATE TABLE health_payment_installments(id varchar(64) PRIMARY KEY,payment_id varchar(64) REFERENCES health_payments(id),amount numeric(14,2),method text,reference text,created_by text,paid_at timestamptz DEFAULT now());
    INSERT INTO health_patients VALUES('p1','Paciente','Ficticio','V-10000001'),('p2','Paciente','Ficticio','V-10000002');
    INSERT INTO health_payments (id,patient_id,amount,currency,status,sale_id,invoice_number)
    VALUES ('h1','p1',100,'USD','pending',NULL,'PRUEBA-001'),('h2','p1',100,'USD','pending','venta-ficticia','PRUEBA-002'),('h3','p2',30,'USD','paid',NULL,'PRUEBA-003');
    INSERT INTO health_payment_installments(id,payment_id,amount,method,created_by)
    VALUES ('ya-registrado','h1',20,'Efectivo','prueba');`);
  await initializeClinicBilling(sql as any);
  await pool.query(`INSERT INTO health_billing_charges(company_id,id,patient_id,author_id,lines,currency,total_cents,paid_cents,billed_at,bill_number)
    VALUES ($1,$2,'p2','prueba','[1]','USD',2500,1200,now(),'CL-2'),
    ('another-clinic',$3,'p2','prueba','[]','USD',8800,0,now(),'CL-99')`,[company,randomUUID(),randomUUID()]);
  const app=express();
  app.use(express.json(),(req,_res,next)=>{Object.assign(req,{tenant:{companyId:company,industryTemplate:'health',role:'cashier',uid:String(req.headers['x-test-cashier']||'caja1')}});next();});
  registerClinicBillingRoutes(app,{getNeonSql:()=>sql as any,initDatabaseSchema:async()=>{}});
  server=await new Promise<Server>(resolve=>{const http=app.listen(0,'127.0.0.1',()=>resolve(http));});
  const root='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/health/billing/prior-payments';
  const patients=await (await fetch(root.replace('/prior-payments','/reception-patients')+'?q=V-10000002')).json();
  assert.deepEqual(patients.patients.map((p:{id:string})=>p.id),['p2']);
  const separated=await (await fetch(root+'?patientId=p2')).json();
  assert.deepEqual(separated.items.map((h:{id:string})=>h.id),['h3']);
  const issued=await (await fetch(root.replace('/prior-payments','/queue')+'?state=issued&patientId=p2')).json();
  assert.equal(issued.charges.length,1);
  assert.equal(issued.charges[0].bill_number,'CL-2');
  assert.equal(issued.charges[0].total_cents-issued.charges[0].paid_cents,1300);
  assert.deepEqual(issued.charges[0].lines,[]);
  const pay=(id:string,uid:string,requestId:string,amount:string,reference:string)=>fetch(root+'/'+id+'/receipts',{
   method:'POST',headers:{'Content-Type':'application/json','X-Test-Cashier':uid},body:JSON.stringify({requestId,amount,method:'Transferencia',reference}),
  });
  const first=randomUUID(),second=randomUUID();
  const titles=['caja1','caja2'], refs=['SIM-1','SIM-2'], ids=[first,second];
  const results=await Promise.all(ids.map((id,i)=>pay('h1',titles[i],id,'60.00',refs[i])));
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
  const winner=results.findIndex(r=>r.status===201);
  assert.equal((await pay('h1',titles[winner],ids[winner],'60.00',refs[winner])).status,200);
  assert.equal((await pay('h1','caja1',randomUUID(),'20.00',refs[winner])).status,409);
  assert.equal((await pay('h1','caja2',randomUUID(),'20.00','SIM-3')).status,201);
  assert.equal((await pay('h1','caja1',randomUUID(),'0.01','SIM-4')).status,409);
  assert.equal((await pay('h2','caja1',randomUUID(),'1.00','SIM-5')).status,409);
  const prior=(await (await fetch(root+'?q=PRUEBA-001')).json()).items[0];
  assert.equal(prior.amount,'100.00');assert.equal(prior.installments,'100.00');
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM health_payment_installments WHERE payment_id='h1'")).rows[0].n,3);
 }finally{
  if(server)await new Promise<void>(r=>server!.close(()=>r()));
  await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await pool.end();
  if(old===undefined)delete process.env.NEXOSS_UNIFIED_RECEPTION_COMPANY_ID;else process.env.NEXOSS_UNIFIED_RECEPTION_COMPANY_ID=old;
 }
});

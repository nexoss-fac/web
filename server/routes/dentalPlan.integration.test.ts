import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {initializeClinicBilling} from './clinicBillingRoutes.ts';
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
 try{
  await admin.query('CREATE SCHEMA '+schema);
  await pool.query("CREATE TABLE health_patients (id varchar(64) PRIMARY KEY); INSERT INTO health_patients VALUES ('p1'),('p2')");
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
 }finally{
  await pool.end();await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await admin.end();
 }
});

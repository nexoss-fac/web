import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import express from 'express';
import type {Server} from 'node:http';
import {registerClinicBillingRoutes} from './clinicBillingRoutes.ts';
import {unifiedReceptionEnabled} from './clinicReceptionScope.ts';
const enabled='tenant-intermed-fixture';
const other='tenant-other-fixture';
const url='/api/health/billing';
const requestId='95fa3000-6ad3-47d3-ad67-9bde1e122532';
const fixtureId='previous-fixture';
let server:Server;
let root:string;
const callers:string[]=[];
let transactionRuns=0, inserted=false, simulateExisting=false;
function sql(parts:TemplateStringsArray,...params:unknown[]){
 const text=parts.join('?');
 callers.push(text);
 return {text,params};
}
sql.transaction=async(queries:{text:string;params:unknown[]}[],options:unknown)=>{
 transactionRuns++;
 assert.match((await queries[0]).text,/FOR UPDATE/);
 assert.match((await queries[1]).text,/h.status='pending'/);
 assert.match((await queries[1]).text,/nullif\(trim\(h.sale_id\),''\) IS NULL/);
 assert.match((await queries[1]).text,/AND NOT EXISTS/);
 assert.deepEqual(options,{isolationLevel:'ReadCommitted'});
 return [[],inserted?[{id:requestId}]:[]];
};
const original=process.env.NEXOSS_UNIFIED_RECEPTION_COMPANY_ID;
before(async()=>{
 process.env.NEXOSS_UNIFIED_RECEPTION_COMPANY_ID=enabled;
 const app=express();app.use(express.json());
 app.use((req,_res,next)=>{
  Object.assign(req,{tenant:{companyId:req.headers['x-company-id'],role:req.headers['x-test-role']||'cashier',uid:'mock-user',industryTemplate:'health'}});
  next();
 });
 const callable=Object.assign(async(parts:TemplateStringsArray,...params:unknown[])=>{
  const query=sql(parts,...params);
  if(query.text.includes('INSERT')||query.text.includes('FOR UPDATE'))return query;
  if(query.text.includes('IS NOT DISTINCT FROM'))return simulateExisting?[{id:requestId}]:[];
  return [{id:fixtureId,amount:'100.00',installments:'30.00',status:'pending'}];
 },{transaction:sql.transaction});
 registerClinicBillingRoutes(app,{getNeonSql:()=>callable as any,initDatabaseSchema:async()=>{}});
 await new Promise<void>(resolve=>{server=app.listen(0,'127.0.0.1',resolve);});
 root='http://127.0.0.1:'+(server.address() as {port:number}).port+url;
});
after(async()=>{if(original===undefined)delete process.env.NEXOSS_UNIFIED_RECEPTION_COMPANY_ID;else process.env.NEXOSS_UNIFIED_RECEPTION_COMPANY_ID=original;await new Promise<void>(r=>server?.close(()=>r()));});
const get=(path:string,tenant=enabled,role='cashier')=>fetch(root+path,{headers:{'X-Company-Id':tenant,'X-Test-Role':role}});
const pay=(body:object)=>fetch(root+'/prior-payments/'+fixtureId+'/receipts',{method:'POST',headers:{'X-Company-Id':enabled,'Content-Type':'application/json'},body:JSON.stringify(body)});
test('only the configured health company is enabled',()=>{
 assert.equal(unifiedReceptionEnabled({companyId:enabled,industryTemplate:'health'},enabled),true);
 assert.equal(unifiedReceptionEnabled({companyId:other,industryTemplate:'health'},enabled),false);
 assert.equal(unifiedReceptionEnabled({companyId:enabled,industryTemplate:'retail'},enabled),false);
 assert.equal(unifiedReceptionEnabled({companyId:enabled,industryTemplate:'health'},' '),false);
});
test('reception is company-scoped, private, and unavailable to doctors',async()=>{
 assert.deepEqual(await (await get('/reception-availability',other)).json(),{enabled:false});
 assert.equal((await get('/prior-payments',other)).status,404);
 assert.equal((await get('/prior-payments',enabled,'doctor')).status,403);
 const res=await get('/prior-payments?q=fixture');
 assert.equal(res.headers.get('cache-control'),'private, no-store');
 assert.equal(res.status,200);
 assert.equal((await res.json()).items[0].installments,'30.00');
 assert.match(callers.at(-1)!,/FROM health_payments/);
 assert.doesNotMatch(callers.at(-1)!,/notes|national_id/);
});
test('requires an electronic reference and routes only valid abonos to the locked transaction',async()=>{
 const start=transactionRuns;
 assert.equal((await pay({requestId,amount:'30.00',method:'Transferencia'})).status,400);
 assert.equal(transactionRuns,start);
 inserted=true;
 assert.equal((await pay({requestId,amount:'30.00',method:'Transferencia',reference:'BNC-99'})).status,201);
 assert.equal(transactionRuns,start+1);
});
test('retry returns the already posted abono; unavailable account or excess returns conflict',async()=>{
 inserted=false;simulateExisting=true;
 assert.equal((await pay({requestId,amount:'30.00',method:'Efectivo'})).status,200);
 simulateExisting=false;
 assert.equal((await pay({requestId,amount:'30.00',method:'Efectivo'})).status,409);
});

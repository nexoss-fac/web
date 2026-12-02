import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { initializeDentalConsentSchema, registerDentalConsentRoutes } from './dentalConsentRoutes.ts';
import { validateConsentMetadata } from '../../src/domain/dentalConsent.ts';

test('validates consent type, date, template version and control-free case title',()=>{
 const input={type:'complex',procedure:encodeURIComponent('Extracción de prueba'),signedDate:'2026-12-02',version:'v1'};
 assert.equal(validateConsentMetadata(input)?.procedure,'Extracción de prueba');
 assert.equal(validateConsentMetadata({...input,signedDate:'2026-02-31'}),null);
 assert.equal(validateConsentMetadata({...input,version:''}),null);
 assert.equal(validateConsentMetadata({...input,procedure:'%0a'}),null);
 assert.equal(validateConsentMetadata({...input,type:'blanket'}),null);
});
const modulePath=process.env.DENTAL_ODONTOGRAM_PGLITE_MODULE;
test('consent document archive is clinical, tenant-specific and returns the original', {skip:!modulePath},async()=>{
 const {PGlite}=await import(modulePath!);
 const db=new PGlite();
 const sql=(async (parts:TemplateStringsArray,...args:unknown[])=>{
   return (await db.query(parts.map((p,index)=>p+(index<args.length?'$'+(index+1):'')).join(''),args)).rows;
 }) as unknown as Parameters<typeof initializeDentalConsentSchema>[0];
 await db.exec(`
   CREATE TABLE health_patients(id varchar(64) PRIMARY KEY);
   CREATE TABLE health_consultations(id varchar(64) PRIMARY KEY,patient_id varchar(64));
   CREATE TABLE health_professional_profiles(company_id text,user_id text,full_name text,professional_title text,specialty text,mpps text,cmeb text);
   INSERT INTO health_patients VALUES ('a'),('b');
   INSERT INTO health_consultations VALUES ('visit-a','a'),('visit-b','b');
   INSERT INTO health_professional_profiles VALUES ('one','doctor','Odontóloga ficticia','Dra.','Prueba','12','34');
 `);
 await initializeDentalConsentSchema(sql);
 const app=express();
 app.use(express.json(),(req,_res,next)=>{
   (req as TenantAuthenticatedRequest).tenant={uid:'doctor',companyId:req.get('x-tenant')||'one',
     role:(req.get('x-test-role')||'doctor') as 'doctor',industryTemplate:'health',healthSpecialty:req.get('x-general')?undefined:'dentistry'};
   next();
 });
 registerDentalConsentRoutes(app,{getNeonSql:()=>sql,initDatabaseSchema:async()=>{}});
 const server=app.listen(0,'127.0.0.1');
 await new Promise<void>(resolve=>server.once('listening',resolve));
 const address=server.address();assert.ok(address&&typeof address!=='string');
 const base='http://127.0.0.1:'+address.port+'/api/health/patients/';
 const url=(p='a')=>base+p+'/dental-consents';
 const prefix='%PDF-1.4\n', object='1 0 obj\n<</Type /Catalog>>\nendobj\n';
 const pdf=Buffer.from(prefix+object+'xref\n0 2\n0000000000 65535 f\n0000000009 00000 n\ntrailer\n<</Size 2 /Root 1 0 R>>\nstartxref\n'+(prefix.length+object.length)+'\n%%EOF\n');
 const post=(extra:Record<string,string>={},body=pdf)=>fetch(url(),{method:'POST',body:new Uint8Array(body), headers:{'content-type':'application/octet-stream','x-consent-type':'simple','x-consent-procedure':'Prueba','x-consent-date':'2026-12-02','x-consent-version':'v1','x-consent-visit':'visit-a',...extra}});
 try {
   assert.equal((await post({'x-test-role':'owner'})).status,403);
   assert.equal((await post({'x-consent-visit':'visit-b'})).status,404);
   assert.equal((await post({},Buffer.from('no PDF'))).status,415);
   const created=await post();assert.equal(created.status,201);
   const {id}=await created.json();
   assert.equal((await post()).status,409);
   const read=await (await fetch(url(),{headers:{'x-test-role':'owner'}})).json();
   assert.equal(read.items[0].author,'Odontóloga ficticia');
   assert.equal(read.items[0].version,'v1');
   const file='/'+id+'/file';
   const original=await fetch(url()+file);
   assert.equal(original.headers.get('cache-control'),'private, no-store');
   assert.match(original.headers.get('content-disposition')||'',/^attachment/);
   assert.deepEqual(Buffer.from(await original.arrayBuffer()),pdf);
   assert.equal((await fetch(url('b')+file)).status,404);
   assert.equal((await fetch(url()+file,{headers:{'x-tenant':'two'}})).status,404);
   assert.equal((await fetch(url()+file,{headers:{'x-general':'yes'}})).status,403);
 } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));await db.close();}
});

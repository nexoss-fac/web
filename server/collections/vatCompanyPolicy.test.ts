import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import express from 'express';
import {tenantStorageContext,type TenantStorageContext} from '../multiempresa/companyAccess.ts';
import {registerCollectionsRoutes} from '../routes/collectionsRoutes.ts';
import {vatIntakeEnabled,normalizeVatAgentRif} from './vatCompanyPolicy.ts';

const manufacturing='a1111111-1111-4111-8111-111111111111';
const retail='b2222222-2222-4222-8222-222222222222';
const third='c3333333-3333-4333-8333-333333333333';
const fitgurt='d20b38eb-6cea-4b5f-85f1-b89b084e3a44';
const context=(companyId:string,industryTemplate:TenantStorageContext['industryTemplate']='other',role:TenantStorageContext['role']='owner'):TenantStorageContext=>
  ({companyId,industryTemplate,role,connectionString:'postgres://isolated-fixture',uid:'fixture'});

test('la retención es opt-in por empresa, no por rubro, y exige conexión de empresa',()=>{
  const env={NEXOSS_FITGURT_VAT_RETENTIONS:'true',NEXOSS_VAT_RETENTION_COMPANY_IDS:retail+', invalid , *'};
  assert.equal(vatIntakeEnabled(context(fitgurt,'food_manufacturing'),env),true);
  assert.equal(vatIntakeEnabled(context(manufacturing,'manufacturing'),env),false);
  assert.equal(vatIntakeEnabled(context(retail),env),true);
  assert.equal(vatIntakeEnabled({...context(retail),connectionString:undefined},env),false);
  assert.equal(vatIntakeEnabled(context(third),env),false);
  assert.equal(normalizeVatAgentRif('j-12345678-9'),'J123456789');
  assert.equal(normalizeVatAgentRif('j-12345678'),'');
});
test('Facturación guarda por empresa y RIF sin crear facturas, cobros o retenciones', {skip:!process.env.PGLITE_ENTRY},async()=>{
  const {PGlite}=await import(pathToFileURL(process.env.PGLITE_ENTRY!).href);
  const db=new PGlite();
  const sql=Object.assign(
    async (strings:TemplateStringsArray,...values:unknown[])=>{
      const query=strings.map((part,i)=>part+(i<values.length?'$'+(i+1):'')).join('');
      return (await db.query(query,values)).rows;
    },
    {query:async (query:string)=>(await db.query(query)).rows},
  );
  const previous=process.env.NEXOSS_VAT_RETENTION_COMPANY_IDS;
  process.env.NEXOSS_VAT_RETENTION_COMPANY_IDS=[manufacturing,retail].join(',');
  const app=express();app.use(express.json());
  app.use((req,_res,next)=>{
    const role=(req.get('x-role')||'owner') as TenantStorageContext['role'];
    tenantStorageContext.run(context(req.get('x-company')||'', 'other',role),next);
  });
  registerCollectionsRoutes(app,{getNeonSql:()=>sql,adminOnly:(_req,_res,next)=>next(),isActiveCollector:async()=>false});
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const port=(server.address() as {port:number}).port;
  const call=(company:string,status?:string,role='owner',rif='J-12345678-9')=>fetch('http://127.0.0.1:'+port+'/api/pos/vat-agent?rif='+rif,{
    method:status?'PUT':'GET',headers:{'X-Company':company,'X-Role':role,'Content-Type':'application/json'},
    ...(status?{body:JSON.stringify({status})}:{}),
  });
  try {
    assert.deepEqual(await (await call(retail)).json(),{enabled:true,status:'unconfirmed'});
    assert.deepEqual(await (await call(retail,'agent','cashier')).json(),{enabled:true,status:'agent'});
    assert.deepEqual(await (await call(retail)).json(),{enabled:true,status:'agent'});
    assert.deepEqual(await (await call(manufacturing)).json(),{enabled:true,status:'unconfirmed'});
    assert.deepEqual(await (await call(third,'agent')).json(),{enabled:false});
    assert.equal((await call(retail,'agent','collector')).status,403);
    assert.equal((await call(retail,'unexpected')).status,400);
    assert.equal((await call(retail,'agent','owner','J-123')).status,400);
    assert.deepEqual((await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows,[{tablename:'nexoss_customer_vat_agent_policy'}]);
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    if(previous===undefined) delete process.env.NEXOSS_VAT_RETENTION_COMPANY_IDS;
    else process.env.NEXOSS_VAT_RETENTION_COMPANY_IDS=previous;
    await db.close();
  }
});

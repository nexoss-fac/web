import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { applyCurrencyConversion, mutateCurrencyConversion, reverseCurrencyConversion, writeCurrencyAwareWorkspace } from './currencyConversions.ts';

const dbUrl=process.env.CONTROL_PLANE_TEST_DATABASE_URL, pgliteEntry=process.env.PGLITE_ENTRY;
test('PostgreSQL: currency conversion and concurrent sale retain their independent cash movements', {skip:!dbUrl&&!pgliteEntry}, async()=>{
 const schema='fx_test_'+randomUUID().replace(/-/g,'');
 let client:{query:(sql:string,params?:any[])=>Promise<{rows:any[]}>; close?:()=>Promise<void>;end?:()=>Promise<void>};
 if(dbUrl){
   const base=new URL(dbUrl);assert.ok(['localhost','127.0.0.1'].includes(base.hostname)&&base.pathname==='/nexoss_test','Only isolated local PostgreSQL is allowed');
   const c=new pg.Client({connectionString:dbUrl});await c.connect();client=c;
 }else{
   const {PGlite}=await import(pathToFileURL(pgliteEntry!).href);client=new PGlite();
 }
 const exec=(sql:string,params?:any[])=>client.query(sql,params);
 const tagged=async (pieces:TemplateStringsArray,...values:any[])=>(await exec(pieces.reduce((out,part,i)=>out+(i?'$'+i:'')+part,''),values)).rows;
 try{
   await exec('CREATE SCHEMA '+schema);await exec('SET search_path TO '+schema);
   await exec("CREATE TABLE nexoss_workspace_state (id text PRIMARY KEY, state jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())");
   const initial={accounts:[{id:'bank-1',nombre:'BNC',moneda:'Bs' as const,saldo:30000},{id:'cash-usd',nombre:'Efectivo USD',moneda:'USD' as const,saldo:35}],sales:[],expenses:[{id:'test-expense',monto_usd:2}],products:[{id:'test-shoe',stock:4}],currencyPurchases:[],currencyRevision:0};
   await writeCurrencyAwareWorkspace(tagged,initial);
   const buy={id:'test-fx-first',fecha:'2026-12-28',metodo:'Dólares Efectivo',tipo_operacion:'compra',monto_bs_gastado:11000,monto_usd_recibido:10,tasa_compra:1100,cuenta_destino_id:'cash-usd',cuenta_origen_id:'bank-1',referencia:'FX-TEST-1'};
   const sale={...initial,sales:[{id:'sale-test',total:20}],accounts:initial.accounts.map(a=>a.id==='cash-usd'?{...a,saldo:55}:a)};
   let interleaved=false;
   const racing=async(pieces:TemplateStringsArray,...values:any[])=>{
     if(!interleaved&&pieces.join('?').includes('UPDATE nexoss_workspace_state SET state=')){
        interleaved=true;
        await mutateCurrencyConversion(tagged,s=>applyCurrencyConversion(s,buy,'test-owner'));
     }
     return tagged(pieces,...values);
   };
   await writeCurrencyAwareWorkspace(racing,sale,{originalAccounts:initial.accounts,saleId:'sale-test'});
   const read=async()=> (await exec('SELECT state FROM nexoss_workspace_state')).rows[0].state;
   let current=await read();assert.ok(interleaved);assert.equal(current.currencyRevision,1);
   assert.deepEqual(current.accounts.map((a:any)=>a.saldo),[19000,65]);
   assert.deepEqual(current.expenses,initial.expenses);assert.deepEqual(current.products,initial.products);
   // A stale unrelated snapshot can no longer erase the accounting receipt for the sale.
   await writeCurrencyAwareWorkspace(tagged,initial,{originalAccounts:initial.accounts});
   await writeCurrencyAwareWorkspace(tagged,sale,{originalAccounts:initial.accounts,saleId:'sale-test'});
   current=await read();assert.deepEqual(current.accounts.map((a:any)=>a.saldo),[19000,65]);assert.equal(current.currencyPurchases.length,1);
   await assert.rejects(writeCurrencyAwareWorkspace(tagged,sale,{originalAccounts:initial.accounts,replaceAccounts:true}),/cuentas cambiaron/);
   const duplicate=await mutateCurrencyConversion(tagged,s=>applyCurrencyConversion(s,buy,'test-owner'));assert.equal(duplicate.duplicate,true);
   await mutateCurrencyConversion(tagged,s=>reverseCurrencyConversion(s,buy.id,'test-owner'));
   current=await read();assert.deepEqual(current.accounts.map((a:any)=>a.saldo),[30000,55]);assert.ok(current.currencyPurchases[0].anulada_at);assert.equal(current.currencyRevision,2);
 }finally{
   await exec('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
   if(client.close)await client.close();else if(client.end)await client.end();
 }
});

import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Server} from 'node:http';
import {test} from 'node:test';
import express from 'express';
import pg from 'pg';
import {registerSalesRoutes} from './salesRoutes.ts';
import {defaultInvoicePrintLayout,invoicePageCss,parseInvoicePrintLayout} from '../../src/domain/invoicePrintLayout.ts';

test('Plantillas: papel real, márgenes separados y límites de validación',()=>{
 const s=defaultInvoicePrintLayout();assert.equal(s.selected,'current');
 s.margins.halfLetter={top:13,bottom:7};s.selected='halfLetter';
 assert.equal(invoicePageCss('halfLetter',s),'@page { size: 215.9mm 139.7mm; margin: 13mm 10mm 7mm 10mm; }');
 assert.equal(invoicePageCss('letter',s),'@page { size: 215.9mm 279.4mm; margin: 10mm 10mm 8mm 10mm; }');
 assert.equal(parseInvoicePrintLayout({...s,selected:'preprinted'}),null);
 assert.equal(parseInvoicePrintLayout({...s,margins:{...s.margins,letter:{top:100,bottom:8}}}),null);
});
const database=process.env.CONTROL_PLANE_TEST_DATABASE_URL;
test('Plantillas: configuración persistente en PostgreSQL solo por Administración y por empresa',{skip:!database},async()=>{
 const schema='invoice_print_'+randomUUID().replaceAll('-','');
 const pool=new pg.Pool({connectionString:database,options:'-c search_path='+schema});
 const sql=(strings:TemplateStringsArray,...values:unknown[])=>pool.query(strings.reduce((acc,s,i)=>i?acc+'$'+i+s:s,''),values).then(r=>r.rows);
 let server:Server|undefined;
 try{
  await pool.query('CREATE SCHEMA '+schema);
  await pool.query(`CREATE TABLE sales_invoice_print_settings(company_id varchar(64) PRIMARY KEY,layout jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now())`);
  const app=express();
  app.use(express.json(),(req,_res,next)=>{Object.assign(req,{tenant:{companyId:String(req.headers['x-test-company']||'a'),role:String(req.headers['x-test-role']||'owner'),uid:'test'}});next();});
  registerSalesRoutes(app,{
   getNeonSql:()=>sql,
   getCompanyProfile:async()=>({legalName:'Empresa ficticia',logoUrl:'javascript:invalid'}),
   readServerStore:()=>({} as any),writeServerStore:()=>{},readLocalSales:()=>[],normalizeSales:rows=>rows,
   updateSale:async()=>{},voidSale:async()=>({ok:false}),
  });
  server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const root='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/company/invoice-layout';
  const req=(role:string,company:string,body?:object)=>fetch(root,{method:body?'PUT':'GET',headers:{'Content-Type':'application/json','X-Test-Role':role,'X-Test-Company':company},body:body?JSON.stringify(body):undefined});
  const original=await (await req('cashier','a')).json();
  assert.equal(original.layout.selected,'current');assert.equal(original.brand.logoUrl,'');
  const state=defaultInvoicePrintLayout();state.selected='halfLetter';state.margins.halfLetter={top:12,bottom:9};
  assert.equal((await req('cashier','a',state)).status,403);
  assert.equal((await req('admin','a',state)).status,200);
  assert.deepEqual((await (await req('cashier','a')).json()).layout,state);
  assert.equal((await (await req('cashier','b')).json()).layout.selected,'current');
  assert.equal((await req('doctor','a')).status,403);
 }finally{
  if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
  await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await pool.end();
 }
});
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Server} from 'node:http';
import {test} from 'node:test';
import express from 'express';
import pg from 'pg';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SalePrintSheet} from '../../src/components/common/SalePrintSheet.tsx';
import type {Sale} from '../../src/types.ts';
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
test('Forma libre preimpresa: omite el encabezado comercial sin quitar folio, IVA ni aviso de representación',()=>{
 const layout=defaultInvoicePrintLayout();
 const sale={id:'s',numero_factura:'F-PRUEBA',estado:'anulada',fecha:'2026-12-16T12:00:00Z',cliente_nombre:'Cliente de prueba',aplica_iva:true,porcentaje_iva:16} as Sale;
 const settings={companyId:'a',layout,brand:{legalName:'Razón comercial de prueba',tradeName:'Nombre comercial',taxId:'J-PRUEBA',address:'Dirección preimpresa',logoUrl:'https://example.test/logo.png'}};
 layout.margins.halfLetter={top:24,bottom:13,hideCompanyHeader:true};
 const parsed=parseInvoicePrintLayout(layout);
 assert.deepEqual(parsed,layout);
 assert.equal(parseInvoicePrintLayout({...layout,margins:{...layout.margins,halfLetter:{top:24,bottom:13,hideCompanyHeader:'true'}}}),null);
 const out=(paper:'letter'|'halfLetter')=>renderToStaticMarkup(React.createElement(SalePrintSheet,{sale,settings,paper}));
 const normal=out('letter');
 for(const name of ['Razón comercial de prueba','J-PRUEBA','Nombre comercial','Dirección preimpresa','Logo de la empresa'])assert.ok(normal.includes(name));
 const preprinted=out('halfLetter');
 for(const name of ['Razón comercial de prueba','J-PRUEBA','Nombre comercial','Dirección preimpresa','Logo de la empresa'])assert.ok(!preprinted.includes(name));
 for(const name of ['F-PRUEBA','ANULADA','Cliente de prueba','IVA (16%)','Representación del comprobante registrado en NEXOSS'])assert.ok(preprinted.includes(name));
 assert.match(invoicePageCss('halfLetter',layout),/margin: 24mm 10mm 13mm 10mm/);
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
  const state=defaultInvoicePrintLayout();state.selected='halfLetter';state.margins.halfLetter={top:12,bottom:9,hideCompanyHeader:true};
  assert.equal((await req('cashier','a',state)).status,403);
  assert.equal((await req('admin','a',state)).status,200);
  assert.deepEqual((await (await req('cashier','a')).json()).layout,state);
  assert.deepEqual((await (await req('cashier','b')).json()).layout,defaultInvoicePrintLayout());
  assert.equal((await req('doctor','a')).status,403);
 }finally{
  if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
  await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await pool.end();
 }
});
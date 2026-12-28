import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { CompanyPaymentProcessSettings } from '../../src/components/admin/CompanyPaymentProcessSettings';
import { PostgresControlPlaneRepository } from '../../server/multiempresa/postgresControlPlaneRepository.ts';
import type { CompanyPaymentProcesses } from '../../src/domain/companyPaymentProcesses.ts';

const pgEntry=process.env.PGLITE_ENTRY;
const domEntry=process.env.HAPPY_DOM_ENTRY;
const allOff={cashea:false,bdvVerification:false,binancePayRequested:false};
const allOn={cashea:true,bdvVerification:true,binancePayRequested:true};

test('isolated SQL repository enforces owner/company and preserves workspace fields', {skip:!pgEntry}, async()=>{
  const {PGlite}=await import(pathToFileURL(pgEntry!).href);
  const db=new PGlite();
  try {
    await db.exec(`
      CREATE TABLE platform_users(id text PRIMARY KEY,auth_provider text,auth_subject text);
      CREATE TABLE platform_companies(id text PRIMARY KEY,status text,workspace jsonb,updated_at timestamptz);
      CREATE TABLE company_memberships(user_id text,company_id text,role text,status text);
      CREATE TABLE platform_audit_events(id text,actor_user_id text,company_id text,action text,resource_type text,outcome text,metadata jsonb);
      INSERT INTO platform_users VALUES ('user-a','firebase','owner-a'),('user-b','firebase','owner-b'),('user-c','firebase','cashier-a'),('user-d','firebase','admin-a');
      INSERT INTO platform_companies VALUES ('company-a','active','{"industryTemplate":"footwear","mainBranchName":"Sucursal A"}',NOW()),
        ('company-b','active','{"industryTemplate":"commerce"}',NOW());
      INSERT INTO company_memberships VALUES ('user-a','company-a','owner','active'),('user-b','company-b','owner','active'),
        ('user-c','company-a','cashier','active'),('user-d','company-a','admin','active');
    `);
    const repo=new PostgresControlPlaneRepository({connect:async()=>({
      query:async(sql:string,values?:unknown[])=>{const result=await db.query(sql,values);return {...result,rowCount:result.affectedRows??result.rows.length};},
      release:()=>undefined,
    }),end:async()=>undefined} as any);
    assert.equal(await repo.updatePaymentProcesses('company-b','owner-a',allOn),false);
    assert.equal(await repo.updatePaymentProcesses('company-a','cashier-a',allOn),false);
    assert.equal(await repo.updatePaymentProcesses('company-a','admin-a',allOn),false);
    assert.equal(await repo.updatePaymentProcesses('company-a','owner-a',allOn),true);
    const rows=(await db.query('SELECT id,workspace FROM platform_companies ORDER BY id')).rows;
    assert.deepEqual(rows,[{id:'company-a',workspace:{industryTemplate:'footwear',mainBranchName:'Sucursal A',paymentProcesses:allOn}},
      {id:'company-b',workspace:{industryTemplate:'commerce'}}]);
    assert.deepEqual((await db.query('SELECT company_id,action FROM platform_audit_events')).rows,[{company_id:'company-a',action:'company.payment_processes_updated'}]);
  }finally { await db.close(); }
});
test('actual company settings component submits exactly three boolean preferences to active company and keeps Binance unavailable', {skip:!domEntry}, async()=>{
  const {Window}=await import(pathToFileURL(domEntry!).href);
  const win=new Window({url:'http://localhost'});
  const prev=new Map<string,PropertyDescriptor|undefined>();
  const preferences=new Map<string,CompanyPaymentProcesses>([['company-a',{...allOn,binancePayRequested:false}],['company-b',allOff]]);
  const requests:Array<{companyId:string,body:unknown}>=[];
  const fetchFixture=async(_url:string,init:RequestInit={})=>{
    const id=new Headers(init.headers).get('x-company-id')!;
    if(init.method==='PUT') {
      const body=JSON.parse(String(init.body));requests.push({companyId:id,body});preferences.set(id,body);
    }
    return new Response(JSON.stringify({companyId:id,processes:preferences.get(id),canEdit:id==='company-a',binancePayAvailable:false,bdvVerificationAvailable:false}));
  };
  const globals:Record<string,unknown>={window:win,document:win.document,navigator:win.navigator,HTMLElement:win.HTMLElement,
    HTMLInputElement:win.HTMLInputElement,Event:win.Event,CustomEvent:win.CustomEvent,IS_REACT_ACT_ENVIRONMENT:true,fetch:fetchFixture};
  for(const [name,value] of Object.entries(globals)){prev.set(name,Object.getOwnPropertyDescriptor(globalThis,name));Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});}
  const {createRoot}=await import('react-dom/client');
  const {act}=React,container=win.document.createElement('div');win.document.body.appendChild(container);
  const root=createRoot(container as unknown as HTMLElement);
  try{
    await act(async()=>root.render(<CompanyPaymentProcessSettings key="company-a" companyId="company-a"/>));
    const checks=[...container.querySelectorAll('input[type=checkbox]')] as any[];
    assert.equal(checks.length,3); assert.equal(checks[0].checked,true);assert.equal(checks[1].checked,true);assert.equal(checks[2].checked,false);
    assert.match(container.textContent,/No disponible todavía/);
    assert.match(container.textContent,/Pendiente de conexión para esta empresa/);
    await act(async()=>checks[2].click());
    const button=[...container.querySelectorAll('button')].find((item:any)=>item.textContent.includes('Guardar procesos'))!;
    assert.ok(button);
    await act(async()=>button.click());
    assert.deepEqual(requests,[{companyId:'company-a',body:allOn}]);
    assert.equal(preferences.get('company-b')?.binancePayRequested,false);
    await act(async()=>root.render(<CompanyPaymentProcessSettings key="company-b" companyId="company-b"/>));
    const other=[...container.querySelectorAll('input[type=checkbox]')] as any[];
    assert.equal(other.length,3); assert.ok(other.every(check=>check.checked===false&&check.disabled===true));
    assert.match(container.textContent,/Solo la propietaria/);
    assert.equal(container.querySelector('button'),null);
  }finally{
    await act(async()=>root.unmount());
    for(const [name,descriptor] of prev){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete (globalThis as any)[name];}
    await win.happyDOM.abort();
  }
});

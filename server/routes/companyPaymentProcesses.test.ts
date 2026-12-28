import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createCompanyAccessMiddleware } from '../multiempresa/companyAccess.ts';
import { type PlatformState, type LocalPlatformStore } from '../multiempresa/platformStore.ts';
import { registerCompanyPaymentProcessRoutes } from './companyPaymentProcesses.ts';
import { companyBdvVerificationAvailable, initialCompanyPaymentProcesses, resolveCompanyPaymentProcesses, parseCompanyPaymentProcesses, type CompanyPaymentProcesses } from '../../src/domain/companyPaymentProcesses.ts';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';

const A = MAKD_CREDIT_COMPANY_ID;
const B = '22222222-2222-4222-8222-222222222222';
const off = { cashea: false, bdvVerification: false, binancePayRequested: false };
const requested = { cashea: true, bdvVerification: true, binancePayRequested: true };

test('legacy defaults preserved; new company opts in and malformed values never enable', () => {
  assert.deepEqual(resolveCompanyPaymentProcesses(undefined), { cashea:true, bdvVerification:true, binancePayRequested:false });
  assert.deepEqual(initialCompanyPaymentProcesses(undefined), off);
  assert.deepEqual(initialCompanyPaymentProcesses(requested), requested);
  assert.deepEqual(resolveCompanyPaymentProcesses({ binancePayRequested:'true' }), off);
  assert.deepEqual(resolveCompanyPaymentProcesses(null), off);
  assert.equal(companyBdvVerificationAvailable(B,null),false);
  assert.equal(parseCompanyPaymentProcesses({ ...requested, secret:'fake' }), null);
  assert.equal(parseCompanyPaymentProcesses({ ...requested, bdvVerification:'false' }), null);
  assert.equal(companyBdvVerificationAvailable(A,requested),true);
  assert.equal(companyBdvVerificationAvailable(A,off),false);
  assert.equal(companyBdvVerificationAvailable(B,requested),false);
  assert.equal(companyBdvVerificationAvailable(B,undefined),true); // compatibility for pre-existing rows
  assert.throws(() => initialCompanyPaymentProcesses({ companyId:B }));
});

test('real HTTP: tenant-scoped owner preferences, cashier read-only and independent BDV gate', async () => {
  const state: PlatformState = {
    companies: [{id:A,status:'active',workspace:{industryTemplate:'footwear'}},{id:B,status:'active',workspace:{industryTemplate:'commerce',paymentProcesses:off}}] as any,
    users: [{id:'owner-a',subject:'owner-a'},{id:'owner-b',subject:'owner-b'},{id:'cashier-a',subject:'cashier-a'},{id:'admin-a',subject:'admin-a'}] as any,
    memberships: [
      { companyId:A,userId:'owner-a',role:'owner',status:'active' },
      { companyId:B,userId:'owner-b',role:'owner',status:'active' },
      { companyId:A,userId:'cashier-a',role:'cashier',status:'active' },
      { companyId:A,userId:'admin-a',role:'admin',status:'active' },
    ] as any,
    plans:[{id:'trial',active:true,modules:['pos'],limits:{products:500}}] as any,
    subscriptions:[{companyId:A,planId:'trial',status:'active',currentPeriodEnd:'2999-01-01T00:00:00Z'},{companyId:B,planId:'trial',status:'active',currentPeriodEnd:'2999-01-01T00:00:00Z'}] as any,
    audit:[],invitations:[],
  };
  const app = express(); app.use(express.json());
  app.use((req:any,_res,next)=>{req.firebaseIdentity={uid:req.get('x-test-user')};next();});
  app.use('/api',createCompanyAccessMiddleware({readState:()=>state} as LocalPlatformStore));
  const mutations: string[] = [];
  registerCompanyPaymentProcessRoutes(app,(companyId,actorUid,processes)=>{
    mutations.push(companyId);
    assert.ok((companyId===A && actorUid==='owner-a') || (companyId===B && actorUid==='owner-b'));
    const company=state.companies.find(c=>c.id===companyId)!;
    company.workspace={...company.workspace,paymentProcesses:processes};return true;
  });
  let bankInvocations=0;
  app.get('/api/bdv/status',(_req,res)=>res.json({synthetic:'configured'}));
  app.post('/api/bdv/verificar',(_req,res)=>{bankInvocations++;res.json({simulated:true});});
  const server=app.listen(0,'127.0.0.1');
  try {
    await new Promise<void>(resolve=>server.once('listening',resolve));
    const origin='http://127.0.0.1:'+(server.address() as any).port;
    const call=async(companyId:string,user:string,method='GET',body?:unknown,route='/api/company/payment-processes')=>{
      const r=await fetch(origin+route,{method,headers:{'x-company-id':companyId,'x-test-user':user,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
      return {status:r.status,data:await r.json(),cache:r.headers.get('cache-control')};
    };
    const initial=await call(A,'cashier-a');
    assert.equal(initial.status,200);assert.equal(initial.data.canEdit,false);assert.equal(initial.data.binancePayAvailable,false);
    assert.equal(initial.data.bdvVerificationAvailable,true);assert.match(initial.cache!,/no-store/);
    assert.equal((await call(B,'owner-a')).status,403);
    assert.equal((await call(B,'owner-a','PUT',requested)).status,403);
    assert.equal((await call(A,'cashier-a','PUT',requested)).status,403);
    assert.equal((await call(A,'admin-a','PUT',requested)).status,403);
    assert.equal((await call(A,'owner-a','PUT',{...off,companyId:B})).status,400);
    assert.equal((await call(A,'owner-a','PUT',off)).status,200);
    assert.equal((await call(A,'cashier-a','POST',{},'/api/bdv/verificar')).status,403);
    // A pre-existing tenant without a preference keeps its historical gate.
    // A new/explicit opt-in does not inherit global credentials.
    delete state.companies[1].workspace.paymentProcesses;
    assert.equal((await call(B,'owner-b','POST',{},'/api/bdv/verificar')).status,200);
    assert.equal((await call(B,'owner-b','GET',undefined,'/api/bdv/status')).status,200);
    const b=await call(B,'owner-b','PUT',requested);
    assert.equal(b.status,200);assert.equal(b.data.bdvVerificationAvailable,false);assert.equal(b.data.binancePayAvailable,false);
    assert.equal((await call(B,'owner-b','POST',{},'/api/bdv/verificar')).status,403);
    assert.equal((await call(B,'owner-b','GET',undefined,'/api/bdv/status')).status,403);
    const a=await call(A,'owner-a','PUT',requested);
    assert.equal(a.status,200); assert.equal(a.data.bdvVerificationAvailable,true);
    assert.equal((await call(A,'cashier-a','POST',{},'/api/bdv/verificar')).status,200);
    assert.equal(bankInvocations,2);assert.deepEqual(mutations,[A,B,A]);
    assert.deepEqual((await call(B,'owner-b')).data.processes,requested);
    assert.deepEqual((await call(A,'cashier-a')).data.processes,requested);
  }finally{await new Promise<void>((resolve)=>server.close(()=>resolve()));}
});

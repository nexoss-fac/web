import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { tenantStorageContext,type TenantAuthenticatedRequest,type TenantStorageContext } from '../multiempresa/companyAccess.ts';
import { registerBinancePayPreviewRoutes,type BinancePayPreviewRouteDeps } from './binancePayPreviewRoutes.ts';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import { syntheticPolicy } from '../banking/binancePayTestFixtures.ts';
import type { BinancePayCompanyPolicy } from '../banking/binancePayPolicy.ts';
const now=Date.parse('2026-12-23T22:40:00.000Z');
const env={NEXOSS_BINANCE_PAY_PILOT_ENABLED:'true',MAKD_BINANCE_PAY_API_KEY:'synthetic-api-key',
  MAKD_BINANCE_PAY_API_SECRET:'synthetic-secret',MAKD_BINANCE_PAY_RECEIVER_UID:'123456789'};
const basePolicy=syntheticPolicy(now,'0.973');
const scope:TenantStorageContext={companyId:MAKD_CREDIT_COMPANY_ID,uid:'fixture-cashier',platformUserId:'fixture-member',role:'cashier',industryTemplate:'footwear'};
const goodInput={transactionId:'PAY_FIXTURE',amountUsdt:'22.00'};

async function setup(){
  let calls=0, policyReads=0, claimReads=0,limiterReads=0;
  let policy:BinancePayCompanyPolicy|null=structuredClone(basePolicy);
  let availability:'available'|'claimed'|'excluded'|'unknown'='available',limit=true;
  let mutateAfterFetch:(()=>void)|null=null;
  const deps:BinancePayPreviewRouteDeps={
    readCompanyPolicy:async company=>{assert.equal(company,scope.companyId);policyReads++;return policy;},
    readReferenceAvailability:async(company,reference)=>{assert.equal(company,scope.companyId);assert.equal(reference,goodInput.transactionId);claimReads++;return availability;},
    acquireReadSlot:async(company,hash)=>{assert.equal(company,scope.companyId);assert.match(hash,/^[a-f0-9]{64}$/);limiterReads++;return limit;},
    env:{...env},now:()=>now,fetchImpl:async()=>{
      calls++;mutateAfterFetch?.();
      return new Response(JSON.stringify({code:'000000',success:true,data:[{
        transactionId:goodInput.transactionId,transactionTime:now-1,amount:'22.00000000',currency:'USDT',orderType:'PAY',
        receiverInfo:{binanceId:env.MAKD_BINANCE_PAY_RECEIVER_UID,name:'PRIVATE_RECEIVER'},
        payerInfo:{name:'PRIVATE_PAYER',email:'PAYER@example.invalid'},
      }]}));
    },
  };
  const app=express();app.use(express.json({strict:false}));
  // Local test harness ONLY: production Firebase/tenant middleware is not mounted.
  app.use((req,_res,next)=>{
    const choice=req.get('x-test-identity');
    if(choice==='none')return next();
    const current={...scope,...(choice==='other'?{companyId:'other-company'}:choice==='auditor'?{role:'auditor' as const}:choice==='unverified'?{platformUserId:undefined}:{})};
    (req as TenantAuthenticatedRequest).tenant=choice==='mismatch'?{...current,uid:'other-uid'}:current;
    tenantStorageContext.run(current,next);
  });
  registerBinancePayPreviewRoutes(app,deps);
  const server=await new Promise<ReturnType<typeof app.listen>>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/pos/binance-pay/preview';
  return {
    deps,setPolicy:(p:BinancePayCompanyPolicy|null)=>{policy=p;},setAvailability:(a:typeof availability)=>{availability=a;},
    setLimit:(l:boolean)=>{limit=l;},setMutation:(m:()=>void)=>{mutateAfterFetch=m;},
    counts:()=>({calls,policyReads,claimReads,limiterReads}),
    response:async(body:unknown=goodInput,identity='cashier')=>{
      const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','x-test-identity':identity},body:JSON.stringify(body)});
      return {status:r.status,cache:r.headers.get('cache-control'),body:await r.json()};
    },
    close:async()=>{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
  };
}
test('preview HTTP contract: no access for wrong/untrusted scope or manipulated client input; no route side effects',async()=>{
  const app=await setup();
  try{
    for(const identity of ['none','other','auditor','unverified','mismatch']){
      assert.equal((await app.response(goodInput,identity)).status,403);
    }
    assert.deepEqual(app.counts(),{calls:0,policyReads:0,claimReads:0,limiterReads:0});
    for(const bad of [{...goodInput,companyId:scope.companyId},{...goodInput,verified:true},{...goodInput,usdEquivalent:22},{...goodInput,transactionId:'PAY_FIXTURE?x=1'},null]){
      assert.equal((await app.response(bad)).status,400);
    }
    assert.equal(app.counts().calls,0);
    const r=await app.response();
    assert.equal(r.status,200);assert.equal(r.cache,'private, no-store');
    assert.deepEqual(r.body,{ok:true,status:'OBSERVED_ONLY',applyAllowed:false,transactionId:'PAY_FIXTURE',amountUsdt:'22.00',
      usdEquivalent:'21.41',usdPerUsdt:'0.973',valuationPolicyId:'fixture-policy',transactionTime:new Date(now-1).toISOString()});
    assert.ok(!JSON.stringify(r.body).includes('PRIVATE'));
    assert.deepEqual(app.counts(),{calls:1,policyReads:2,claimReads:2,limiterReads:1});
  }finally{await app.close();}
});
test('preview HTTP contract: disabled/not exclusive/cutoff/claims/history and quota fail before provider',async()=>{
  const app=await setup();
  try{
    app.deps.env!.NEXOSS_BINANCE_PAY_PILOT_ENABLED='false';assert.equal((await app.response()).body.code,'DISABLED');
    app.deps.env!.NEXOSS_BINANCE_PAY_PILOT_ENABLED='true';
    app.setPolicy(null);assert.equal((await app.response()).body.code,'DISABLED');
    app.setPolicy({...basePolicy,receiverExclusiveAttested:false});assert.equal((await app.response()).body.code,'CONFIGURATION_REQUIRED');
    app.setPolicy({...basePolicy,cutoffUtc:new Date(now+30000).toISOString()});assert.equal((await app.response()).body.code,'CUTOVER_PENDING');
    app.setPolicy(basePolicy);
    app.setAvailability('claimed');assert.equal((await app.response()).status,409);
    app.setAvailability('excluded');assert.equal((await app.response()).status,409);
    app.setAvailability('unknown');assert.equal((await app.response()).status,503);
    app.setAvailability('available');
    app.setLimit(false);assert.equal((await app.response()).status,429);
    assert.equal(app.counts().calls,0);
  }finally{await app.close();}
});
test('preview HTTP contract: stale policy or newly claimed reference is not presented as observed',async()=>{
  const app=await setup();
  try{
    app.setMutation(()=>app.setPolicy({...basePolicy,enabled:false}));
    assert.equal((await app.response()).body.code,'POLICY_CHANGED');
    app.setPolicy(basePolicy);app.setMutation(()=>app.setAvailability('claimed'));
    assert.equal((await app.response()).body.code,'UNAVAILABLE_REFERENCE');
    assert.equal(app.counts().calls,2);
  }finally{await app.close();}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import { guardBinancePayPolicy,approvedUsdCents,type BinancePayCompanyPolicy } from './binancePayPolicy.ts';
import { syntheticPolicy } from './binancePayTestFixtures.ts';
import { verifyBinancePayReceipt } from './binancePay.ts';
import { binancePayClaimParameters } from './binancePayClaim.ts';
const now=Date.parse('2026-12-23T22:40:00.000Z');
const env={NEXOSS_BINANCE_PAY_PILOT_ENABLED:'true',MAKD_BINANCE_PAY_API_KEY:'synthetic-api-key',
  MAKD_BINANCE_PAY_API_SECRET:'synthetic-secret',MAKD_BINANCE_PAY_RECEIVER_UID:'123456789'};
const scope={companyId:MAKD_CREDIT_COMPANY_ID,uid:'cashier-fixture',role:'cashier',industryTemplate:'footwear'} as const;
const policy=syntheticPolicy(now,'0.973');
const cutoff=now-30000;
const cutoffIso=new Date(cutoff).toISOString();
const recent={...policy,cutoffUtc:cutoffIso,valuation:{...policy.valuation,validFromUtc:cutoffIso}};
const proofInput={transactionId:'PAY_FIXTURE',amountUsdt:'22.00'};
const record=(transactionTime:number)=>({transactionId:proofInput.transactionId,transactionTime,amount:'22.00000000',currency:'USDT',orderType:'C2C',receiverInfo:{binanceId:env.MAKD_BINANCE_PAY_RECEIVER_UID}});
const fetchRecord=(transactionTime:number):typeof fetch=>async()=>new Response(JSON.stringify({code:'000000',success:true,data:[record(transactionTime)]}));

test('deployment flag alone is never enabling; company, exclusive receiver, approved API key and historical cutoff attestations required',async()=>{
  let n=0;
  const check=async(companyPolicy:BinancePayCompanyPolicy|null|undefined,changedEnv=env)=>verifyBinancePayReceipt(scope,proofInput,
    {env:changedEnv,companyPolicy,now:()=>now,fetchImpl:async()=>{n++;throw Error('unexpected network');}});
  for(const absent of [null,undefined,{...policy,enabled:false}]){
    assert.deepEqual(await check(absent),{ok:false,code:'DISABLED'});
  }
  for(const invalid of [
    {...policy,companyId:'other-company'},
    {...policy,receiverExclusiveAttested:false},
    {...policy,apiReadOnlyAttested:false},
    {...policy,historyReconciledAttested:false},
    {...policy,apiRegionEligibilityAttested:false},
    {...policy,restrictedEgressAttested:false},
    {...policy,receiverUidSha256:'not bound'},
    {...policy,apiKeySha256:'not bound'},
    {...policy,cutoffUtc:'2026-12-21'},
    {...policy,cutoffUtc:'2026-02-31T00:00:00.000Z'},
    {...policy,cutoverApprovedAtUtc:policy.cutoffUtc},
    {...policy,valuation:null as any},
    {...policy,valuation:{...policy.valuation,usdPerUsdt:''}},
    {...policy,valuation:{...policy.valuation,usdPerUsdt:'1e0'}},
    {...policy,valuation:{...policy.valuation,usdPerUsdt:'0'}},
  ]){
    assert.deepEqual(await check(invalid),{ok:false,code:'CONFIGURATION_REQUIRED'});
  }
  assert.deepEqual(await check(policy,{...env,MAKD_BINANCE_PAY_RECEIVER_UID:'5678'}),{ok:false,code:'CONFIGURATION_REQUIRED'});
  assert.deepEqual(await check(policy,{...env,MAKD_BINANCE_PAY_API_KEY:'rotated-key'}),{ok:false,code:'CONFIGURATION_REQUIRED'});
  assert.equal(n,0);
});

test('future cutoff and expired/not-yet-current valuations block before contacting provider',async()=>{
  const future={...policy,cutoffUtc:new Date(now+30000).toISOString()};
  for(const p of [future,{...policy,cutoffUtc:new Date(now).toISOString()}]){
    assert.deepEqual(guardBinancePayPolicy(scope,p,env,now),{ok:false,code:'CUTOVER_PENDING'});
  }
  assert.deepEqual(guardBinancePayPolicy(scope,{...policy,valuation:{...policy.valuation,validUntilUtc:new Date(now).toISOString()}},env,now),
    {ok:false,code:'VALUATION_INACTIVE'});
  assert.deepEqual(guardBinancePayPolicy(scope,{...policy,valuation:{...policy.valuation,validFromUtc:new Date(now+1).toISOString()}},env,now),
    {ok:false,code:'VALUATION_INACTIVE'});
});

test('exact cutoff boundary is excluded even if Binance returns it, query is clamped and valuation not automatic parity',async()=>{
  for(const time of [cutoff-1,cutoff]){
    assert.deepEqual(await verifyBinancePayReceipt(scope,proofInput,{env,companyPolicy:recent,now:()=>now,fetchImpl:fetchRecord(time)}),
      {ok:false,code:'BEFORE_CUTOVER'});
  }
  const valid=await verifyBinancePayReceipt(scope,proofInput,{env,companyPolicy:recent,now:()=>now,fetchImpl:async url=>{
    const q=new URL(String(url)).searchParams;
    assert.equal(q.get('startTime'),String(cutoff+1));
    return fetchRecord(cutoff+1)(url);
  }});
  assert.equal(valid.ok,true);
  assert.equal(valid.receipt.amountUsdt,'22.00');assert.equal(valid.receipt.amountCents,'2200');
  assert.equal(valid.receipt.usdEquivalentCents,'2141');assert.equal(valid.receipt.usdPerUsdt,'0.973');
  assert.equal(valid.receipt.cutoffUtc,cutoffIso);
  const sale='37876658-9947-4e1d-82ed-0ef9ffe4a15b';
  const claim=binancePayClaimParameters(valid.receipt,sale,scope.companyId);
  assert.equal(claim[9],'2141');
  assert.throws(()=>binancePayClaimParameters({...valid.receipt,usdEquivalentCents:'2200'},sale,scope.companyId));
  assert.throws(()=>binancePayClaimParameters({...valid.receipt,transactionTime:cutoff},sale,scope.companyId));
  assert.equal(approvedUsdCents(1n,50_000_000n),1n); // explicit half-up after conversion
  assert.equal(approvedUsdCents(1n,49_999_999n),null);
});

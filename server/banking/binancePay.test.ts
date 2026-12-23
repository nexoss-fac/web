import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import { verifyBinancePayReceipt } from './binancePay.ts';
import { binancePayClaimParameters } from './binancePayClaim.ts';
import { syntheticPolicy } from './binancePayTestFixtures.ts';

const now = Date.parse('2026-12-23T22:00:00Z');
const companyPolicy=syntheticPolicy(now);
const tenant = { companyId: MAKD_CREDIT_COMPANY_ID, uid: 'cashier-a', role: 'cashier', industryTemplate: 'footwear' } as const;
const env = {
  NEXOSS_BINANCE_PAY_PILOT_ENABLED: 'true', MAKD_BINANCE_PAY_API_KEY: 'synthetic-api-key',
  MAKD_BINANCE_PAY_API_SECRET: 'synthetic-secret', MAKD_BINANCE_PAY_RECEIVER_UID: '123456789',
};
const input = { transactionId: 'M_P_71505104267788288', amountUsdt: '22.00' };
const fixture = {
  transactionId: input.transactionId, amount: '22.00000000', currency: 'USDT',
  transactionTime: now - 1000, orderType: 'C2C',
  receiverInfo: { binanceId: '123456789', name: 'SYNTHETIC PRIVATE RECEIVER' },
  payerInfo: { name: 'SYNTHETIC PRIVATE PAYER', email: 'private@example.invalid' },
};
const payload = (rows: unknown[]) => ({ code: '000000', success: true, data: rows });
const reply = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });
const check = (rows: unknown[], amount: unknown = input.amountUsdt) => verifyBinancePayReceipt(
  tenant, { ...input, amountUsdt: amount }, { env, companyPolicy, now: () => now, fetchImpl: reply(payload(rows)) },
);

test('uses only signed GET on the documented official host, returns minimal exact receipt for an authenticated cashier', async () => {
  const result = await verifyBinancePayReceipt(tenant, input, {
    env, companyPolicy, now: () => now, fetchImpl: async (url, init) => {
      const full = new URL(String(url));
      assert.equal(full.origin + full.pathname, 'https://api.binance.com/sapi/v1/pay/transactions');
      assert.equal(init?.method, 'GET');
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.cache, 'no-store');
      assert.equal(init?.body, undefined);
      assert.equal(new Headers(init?.headers).get('X-MBX-APIKEY'), env.MAKD_BINANCE_PAY_API_KEY);
      const signature = full.searchParams.get('signature');
      full.searchParams.delete('signature');
      assert.equal(signature, createHmac('sha256', env.MAKD_BINANCE_PAY_API_SECRET).update(full.searchParams.toString()).digest('hex'));
      assert.equal(full.searchParams.get('startTime'), String(now - 86_400_000));
      assert.equal(full.searchParams.get('endTime'), String(now));
      assert.equal(full.searchParams.get('timestamp'), String(now));
      assert.equal(full.searchParams.get('limit'), '100');
      return reply(payload([fixture]))();
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) throw Error('Expected receipt');
  assert.equal(result.receipt.amountCents, '2200');
  assert.equal(result.receipt.amountUsdt, '22.00');
  assert.deepEqual(Object.keys(result.receipt).sort(), ['provider','companyId','transactionId','amountUsdt','amountCents','recipientHash','transactionTime','cutoffUtc','valuationPolicyId','usdPerUsdt','usdEquivalentCents'].sort());
  assert.ok(!JSON.stringify(result).includes('SYNTHETIC'));
  assert.ok(!JSON.stringify(result).includes('123456789'));
  assert.ok(!JSON.stringify(result).includes(env.MAKD_BINANCE_PAY_API_SECRET));
  const saleId = '37876658-9947-4e1d-82ed-0ef9ffe4a15b';
  const claim = binancePayClaimParameters(result.receipt, saleId, tenant.companyId);
  assert.equal(claim[0], input.transactionId);
  assert.equal(claim[4], '2200');
  assert.throws(() => binancePayClaimParameters(result.receipt,saleId,'other-company'));
});

test('fails before network for disabled flag, no membership, other tenant, unauthorized roles and missing keys', async () => {
  let requests = 0;
  const noRequest: typeof fetch = async () => { requests++; throw Error('unexpected'); };
  const opts = { env, companyPolicy, now: () => now, fetchImpl: noRequest };
  for (const scope of [null, {...tenant,uid:''}, {...tenant,companyId:'another-company'}, {...tenant,industryTemplate:'health' as const}, {...tenant,role:'auditor' as const}, {...tenant,role:'doctor' as const}]) {
    assert.deepEqual(await verifyBinancePayReceipt(scope, input, opts), {ok:false,code:'FORBIDDEN'});
  }
  assert.deepEqual(await verifyBinancePayReceipt(tenant,input,{...opts,env:{...env,NEXOSS_BINANCE_PAY_PILOT_ENABLED:'false'}}),{ok:false,code:'DISABLED'});
  assert.deepEqual(await verifyBinancePayReceipt(tenant,input,{...opts,env:{...env,MAKD_BINANCE_PAY_API_SECRET:''}}),{ok:false,code:'CONFIGURATION_REQUIRED'});
  for (const amountUsdt of ['0','-22','22e0','22,00','22.000',22,NaN,' 22','00.22','10000000000.00']) {
    assert.deepEqual(await verifyBinancePayReceipt(tenant,{...input,amountUsdt},opts),{ok:false,code:'INVALID_INPUT'});
  }
  assert.deepEqual(await verifyBinancePayReceipt(tenant,{...input,transactionId:'M_P_123&limit=100'},opts),{ok:false,code:'INVALID_INPUT'});
  assert.equal(requests,0);
});

test('does not match by amount alone or partial reference; duplicate history record is ambiguous', async () => {
  assert.deepEqual(await check([{...fixture,transactionId: input.transactionId+'9'}]), {ok:false,code:'NOT_FOUND'});
  assert.deepEqual(await check([fixture,{...fixture}]), {ok:false,code:'AMBIGUOUS'});
  assert.deepEqual(await check(Array.from({length:100},(_,i)=>({...fixture,transactionId:'OTHER_'+i}))), {ok:false,code:'HISTORY_INCOMPLETE'});
});

test('requires incoming USDT, exact receiving UID, eligible Binance Pay type and timestamp', async () => {
  for(const type of ['P2P','PAY_REFUND','PAYOUT','CRYPTO_BOX','C2C_HOLDING','REMITTANCE','SEND_MULTIPLE_V2','UNKNOWN',undefined]) {
    assert.deepEqual(await check([{...fixture,orderType:type}]),{ok:false,code:'NOT_ELIGIBLE'});
  }
  for(const bad of [{amount:'-22.00'},{amount:'0'},{amount:'NaN'},{currency:'BNB'},{amount:22}]) {
    assert.deepEqual(await check([{...fixture,...bad}]),{ok:false,code:'NOT_ELIGIBLE'});
  }
  for(const receiverInfo of [undefined,{binanceId:'123456780'},{binanceId:123456789},{email:'private@example.invalid'}]){
    assert.deepEqual(await check([{...fixture,receiverInfo}]),{ok:false,code:'WRONG_RECIPIENT'});
  }
  for(const transactionTime of [now-86_400_001,now+1,String(now),undefined]){
    assert.deepEqual(await check([{...fixture,transactionTime}]),{ok:false,code:'INVALID_TIME'});
  }
  assert.equal((await check([{...fixture,orderType:'PAY'}])).ok,true);
});

test('partial sale payment supported as exact requested tranche; never silently rounds or applies over/underpayment', async ()=>{
  for(const amount of ['21.99999999','22.00000001','21.99','22.01','44.00']){
    assert.deepEqual(await check([{...fixture,amount}]),{ok:false,code:'AMOUNT_MISMATCH'});
  }
  assert.deepEqual(await check([fixture],'55.00'),{ok:false,code:'AMOUNT_MISMATCH'});
  const p=await check([{...fixture,amount:'0.01000000'}],'0.01');
  assert.ok(p.ok && p.receipt.amountCents === '1');
});

test('provider errors and malformed responses remain unverified, disclose no sensitive data',async()=>{
  for(const fetchImpl of [
    reply({error:'secret'},401),reply({error:'rate'},429),
    reply({code:'999999',success:true,data:[fixture]}),
    reply({code:'000000',success:false,data:[fixture]}),
    reply({code:'000000',success:true,data:null}),
    reply(payload([null])),reply(payload(Array(101).fill(fixture))),
    async()=>new Response('not json'),async()=>{throw Error('private error');},
  ]){
    assert.deepEqual(await verifyBinancePayReceipt(tenant,input,{env,companyPolicy,now:()=>now,fetchImpl}),{ok:false,code:'PROVIDER_UNAVAILABLE'});
  }
});

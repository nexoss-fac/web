import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedCloseEvent, createMakdCloseJob, makdClosePaused } from './makdCloseJob.ts';
const fixture = {
  repository_id:'1423753757',repository:'nexoss-fac/web',ref:'refs/heads/main',
  workflow_ref:'nexoss-fac/web/.github/workflows/makd-cierre-20-caracas.yml@refs/heads/main',
  sub:'repo:nexoss-fac/web:ref:refs/heads/main',event_name:'schedule',
};
test('only the dedicated Actions workflow on main is authorized',()=>{
  assert.equal(approvedCloseEvent(fixture),'schedule');
  assert.equal(approvedCloseEvent({...fixture,event_name:'workflow_dispatch'}),'workflow_dispatch');
  for (const key of Object.keys(fixture)) assert.equal(approvedCloseEvent({...fixture,[key]:'not-the-authorized-claim'}),null);
});
test('disabled, unverified and preview requests do not send',async()=>{
  let count=0;
  const run=async(env:Record<string,string>,claims:typeof fixture,auth='Bearer local-fixture')=>{
    let status=0; let body:unknown;
    const res={set(){return this},status(n:number){status=n;return this},sendStatus(n:number){status=n;return this},json(value:unknown){body=value;return this}};
    const handler=createMakdCloseJob({env,verify:async()=>claims,
      loadAuthorizedReader:async()=>async()=>{count++;return[]},
      now:()=>new Date('2026-12-14T00:00:00Z')});
    await (handler as Function)({get:()=>auth},res,()=>{});
    return [status,body];
  };
  assert.equal((await run({},fixture))[0],404);
  assert.equal((await run({MAKD_CLOSE_JOB_ENABLED:'1'},fixture,''))[0],401);
  assert.equal((await run({MAKD_CLOSE_JOB_ENABLED:'1'},{...fixture,ref:'no'}))[0],403);
  assert.equal(count,0);
  const env={MAKD_CLOSE_JOB_ENABLED:'1',MAKD_CLOSE_OWNER_EMAIL:'owner@example.test'};
  assert.deepEqual(await run(env,fixture),[200,{result:'preview-ok'}]);
  assert.deepEqual(await run({...env,MAKD_CLOSE_JOB_SEND:'1'},{...fixture,event_name:'workflow_dispatch'}),[200,{result:'preview-ok'}]);
  assert.equal(count,2);
});

test('the existing schedule stays enabled until a scoped owner preference explicitly pauses it',async()=>{
  assert.equal(await makdClosePaused(async()=>[{present:null}]),false);
  assert.equal(await makdClosePaused(async(sql)=>sql.includes('to_regclass')?[{present:'table'}]:[]),false);
  const config={kind:'cash_close',time:'20:00',cadence:'daily',enabled:false,audience:'owner'};
  const read=async(sql:string,params:unknown[])=>{
    if(sql.includes('to_regclass')) return [{present:'table'}];
    assert.equal(params[0],'2fcf8bfc-4bdb-4356-ad7b-2c6665f5542d');assert.equal(params[1],'cash_close');
    return [{settings:config}];
  };
  assert.equal(await makdClosePaused(read),true);
  await assert.rejects(()=>makdClosePaused(async sql=>sql.includes('to_regclass')?[{present:'table'}]:[{settings:{...config,audience:'admin'}}]),/Invalid/);
});

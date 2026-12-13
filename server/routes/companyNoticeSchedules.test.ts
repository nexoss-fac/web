import test from 'node:test';
import assert from 'node:assert/strict';
import type { Express, RequestHandler } from 'express';
import { registerCompanyNoticeSchedules } from './companyNoticeSchedules.ts';
import { tenantStorageContext, type TenantStorageContext } from '../multiempresa/companyAccess.ts';
import { noticeDefaults } from '../../src/domain/companyNoticeSchedules.ts';

test('owner settings persist for that tenant and cashier is denied',async t=>{
  const modulePath=process.env.NOTICE_TEST_PGLITE;
  if(!modulePath) {t.skip('requires disposable PostgreSQL test engine');return;}
  const { PGlite }=await import(modulePath);
  const pg=new PGlite();
  try{
    const sql=async (a:TemplateStringsArray,...v:unknown[])=>{
      const q=a.reduce((prev,cur,i)=>i ? prev+'$'+i+cur : cur,'');
      return (await pg.query(q,v)).rows;
    };
    const routes=new Map<string,Function>();
    const app={get:(path:string,_a:unknown,h:Function)=>routes.set('GET',h),put:(path:string,_a:unknown,h:Function)=>routes.set('PUT',h)} as unknown as Express;
    const auth:RequestHandler=(_req,res,next)=>{
      if(tenantStorageContext.getStore()?.role!=='owner') {res.status(403).json({error:'forbidden'});return;}
      next();
    };
    registerCompanyNoticeSchedules(app,auth,(()=>sql) as never);
    async function req(method:string,companyId:string, role:TenantStorageContext['role']='owner',body?:unknown){
      return tenantStorageContext.run({companyId,uid:'fixture',role} as TenantStorageContext,async()=>{
        let status=200,value:any;let allowed=false;
        const res={set(){return this},status(n:number){status=n;return this},json(r:unknown){value=r;return this}};
        auth({} as never,res as never,()=>{allowed=true});
        if(allowed)await routes.get(method)!({body},res);
        return {status,value};
      });
    }
    const a=await req('GET','fixture-one');
    assert.equal(a.value.schedules[0].time,'20:00');
    assert.equal(a.value.cashControl,null);
    assert.equal((await pg.query("SELECT to_regclass('public.nexoss_internal_notice_preferences') AS present")).rows[0].present,null);
    const save=await req('PUT','fixture-one','owner',{...noticeDefaults[0],time:'21:10',enabled:true,audience:'owner'});
    assert.equal(save.status,200);assert.equal(save.value.cashControl,null);
    assert.equal((await req('GET','fixture-one')).value.schedules[0].time,'21:10');
    assert.equal((await req('GET','fixture-two')).value.schedules[0].time,'20:00');
    assert.equal((await req('PUT','fixture-one','cashier',noticeDefaults[0])).status,403);
    assert.equal((await req('PUT','fixture-one','owner',{...noticeDefaults[0],companyId:'fixture-two'})).status,400);
  }finally{await pg.close();}
});

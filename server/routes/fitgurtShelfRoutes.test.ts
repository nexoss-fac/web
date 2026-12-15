import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { registerFitgurtShelfRoutes, validateShelfReview, normalizeShelfBranch } from './fitgurtShelfRoutes.ts';
import type { TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { FITGURT_SHELF_COMPANY } from '../../src/domain/fitgurtShelfPilot.ts';

const fixture={productId:'prod-1795528667770',units:0,backroom:'si',display:'no_aplica',promo:'no_confirmado',issue:'agotado',action:'reponer_anaquel',price:null,currency:null,photo:null,followUpDate:'2026-12-17'};
test('zero shelf stock is not erased when backroom stock exists',()=>{
  assert.equal(validateShelfReview(fixture,false)?.units,0);
  assert.equal(validateShelfReview(fixture,false)?.backroom,'si');
});
test('rejects other SKUs and misleading or incomplete zero stock reports',()=>{
  assert.equal(validateShelfReview({...fixture,productId:'otro'},true),null);
  assert.equal(validateShelfReview({...fixture,units:'0'},true),null);
  assert.equal(validateShelfReview({...fixture,issue:'ninguna'},true),null);
  assert.equal(validateShelfReview({...fixture,action:'ninguna',followUpDate:null},true),null);
});
test('keeps price and currency together and rejects invalid dates',()=>{
  assert.equal(validateShelfReview({...fixture,price:20,currency:'USD'},true)?.currency,'USD');
  assert.equal(validateShelfReview({...fixture,price:20,currency:'EUR'},true),null);
  assert.equal(validateShelfReview({...fixture,followUpDate:'2026-02-30'},true),null);
});
test('rejects unauthorized photo and non-JPEG content',()=>{
  const photo='data:image/jpeg;base64,/9j/2Q==';
  assert.equal(validateShelfReview({...fixture,photo},false),null);
  assert.notEqual(validateShelfReview({...fixture,photo},true),null);
  assert.equal(validateShelfReview({...fixture,photo:'data:image/svg+xml;base64,AAAA'},true),null);
  assert.equal(validateShelfReview({...fixture,photo:'data:image/jpeg;base64,AAAA'},true),null);
});
test('route fails closed for anonymous, another tenant and an unassigned collector',async()=>{
  const app=express();let called=0;
  app.use((req,_res,next)=>{
    const role=req.get('test-role') as 'owner'|'collector'|undefined;
    if(role)(req as TenantAuthenticatedRequest).tenant={companyId:req.get('test-company')!,uid:'test-user',role,industryTemplate:'food_manufacturing',platformUserId:'not-assigned'};
    next();
  });
  registerFitgurtShelfRoutes(app,()=>{called++;return async()=>[];});
  const server=app.listen(0,'127.0.0.1');
  try{
    await new Promise<void>(r=>server.once('listening',()=>r()));
    const {port}=server.address() as {port:number};
    const url='http://127.0.0.1:'+port+'/api/shelf-visits/availability';
    assert.equal((await fetch(url)).status,403);
    assert.equal((await fetch(url,{headers:{'test-role':'owner','test-company':'otra'}})).status,403);
    assert.equal((await fetch(url,{headers:{'test-role':'collector','test-company':FITGURT_SHELF_COMPANY}})).status,403);
    assert.equal(called,0);
    assert.equal((await fetch(url,{headers:{'test-role':'owner','test-company':FITGURT_SHELF_COMPANY}})).status,200);
  }finally{server.close();}
});

test('branch identity normalizes addresses without altering the displayed address',()=>{
  const branch=normalizeShelfBranch({contactId:'cliente-zoco',name:'  Zoco   Centro ',address:' Av.  Principal, San Félix '});
  assert.deepEqual(branch,{contactId:'cliente-zoco',name:'Zoco Centro',address:'Av. Principal, San Félix',addressKey:'avprincipalsanfelix'});
  assert.equal(normalizeShelfBranch({name:'Zoco',address:'Centro'}),null);
  assert.equal(normalizeShelfBranch({contactId:'zoco',name:'Zoco',address:' '}),null);
});

test('new visit uses the selected branch and refuses an invalid or missing branch',async()=>{
  const app=express();app.use(express.json());
  app.use((req,_res,next)=>{
    (req as TenantAuthenticatedRequest).tenant={companyId:FITGURT_SHELF_COMPANY,uid:'test-owner',role:'owner',industryTemplate:'food_manufacturing'};
    next();
  });
  const branch='83ded9b2-86b6-4791-8efb-2515672f25ab';
  const id='074146b6-5906-4081-a7a9-0f952d6ea38c';
  registerFitgurtShelfRoutes(app,()=>async (parts,...args)=>{
    const sql=parts.join('?');
    if(sql.includes('FROM shoe_products'))return [{id:'one'},{id:'two'}];
    if(sql.includes('INSERT INTO nexoss_shelf_home_visits')){
      assert.match(sql,/JOIN business_contacts/);
      assert.deepEqual(args,[id,'test-owner',branch]);return [{id}];
    }
    return [];
  });
  const server=app.listen(0,'127.0.0.1');
  try{
    await new Promise<void>(r=>server.once('listening',()=>r()));
    const {port}=server.address() as {port:number};
    const send=(body:object)=>fetch('http://127.0.0.1:'+port+'/api/shelf-visits',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await send({id})).status,400);
    assert.equal((await send({id,branchId:'invalid'})).status,400);
    const result=await send({id,branchId:branch});
    assert.equal(result.status,200);assert.deepEqual(await result.json(),{id});
  }finally{server.close();}
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import express from 'express';
import {tenantStorageContext} from '../multiempresa/companyAccess.ts';
import {registerLexxGmailRoutes} from '../routes/lexxGmailRoutes.ts';
import {GMAIL_READ_SCOPE,gmailPilotConfig,googleConsentUrl,sealGoogleSecret,openGoogleSecret,
  safeReceiptSearch,checkedProofBytes,RECEIPT_LABEL} from './lexxGmail.ts';

const a='11111111-2222-4333-8444-555555555555',b='66666666-2222-4333-8444-555555555555';
const mailbox='cobros-a@example.com',other='cobros-b@example.com';
const config={
  NEXOSS_LEXX_GMAIL_ENABLED:'true',NEXOSS_LEXX_GMAIL_MAILBOXES:JSON.stringify({[a]:mailbox,[b]:other}),
  NEXOSS_LEXX_GMAIL_CLIENT_ID:'example.test',NEXOSS_LEXX_GMAIL_CLIENT_SECRET:'fixture',
  NEXOSS_LEXX_GMAIL_TOKEN_KEY:Buffer.alloc(32,13).toString('base64'),
  NEXOSS_LEXX_GMAIL_REDIRECT_URI:'https://test.example.com/lexx/gmail/return',
};

test('Gmail is opt-in per company and rejects duplicate addresses and special query operators',()=>{
  assert.equal(gmailPilotConfig(a,{...config,NEXOSS_LEXX_GMAIL_ENABLED:'false'}),null);
  assert.equal(gmailPilotConfig(a,{...config,NEXOSS_LEXX_GMAIL_MAILBOXES:JSON.stringify({[a]:mailbox,[b]:mailbox})}),null);
  const c=gmailPilotConfig(a,config)!;
  const url=new URL(googleConsentUrl(c,'session','verifier'));
  assert.equal(url.origin,'https://accounts.google.com');
  assert.equal(url.searchParams.get('scope'),GMAIL_READ_SCOPE);
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  assert.equal(url.searchParams.get('login_hint'),mailbox);
  assert.equal(safeReceiptSearch('MK-000104'),'has:attachment newer_than:180d "MK-000104"');
  assert.equal(safeReceiptSearch('label:personal OR \"in:anywhere\"'),null);
});
test('a different company cannot decrypt a grant, and renamed non-PDF bytes are rejected',()=>{
  const key=Buffer.alloc(32,12);
  const cipher=sealGoogleSecret('proof-secret',key,'tenant:a');
  assert.notEqual(cipher,'proof-secret');assert.equal(openGoogleSecret(cipher,key,'tenant:a'),'proof-secret');
  assert.throws(()=>openGoogleSecret(cipher,key,'tenant:b'));
  assert.equal(checkedProofBytes(Buffer.from('not pdf').toString('base64url'),'application/pdf',7),null);
});

const pg=process.env.PGLITE_ENTRY;
test('consent, query and attachment use the exact company and label; only the owner can revoke',{skip:!pg},async()=>{
  const {PGlite}=await import(pathToFileURL(pg!).href);
  const db=new PGlite();
  const sql=Object.assign(async(parts:TemplateStringsArray,...values:unknown[])=>
    (await db.query(parts.reduce((s,p,i)=>s+(i?'$'+i:'')+p,''),values)).rows,{query:(q:string)=>db.query(q)});
  const proof=Buffer.from('%PDF-fixture'),observed:string[]=[];
  const message=(id:string,label:string)=>({id,labelIds:[label],internalDate:'1760000000000',payload:{
    headers:[{name:'From',value:'caja@example.com'},{name:'Subject',value:'Comprobante'},{name:'X-Private',value:'never return'}],
    parts:[{mimeType:'application/pdf',filename:'recibo.pdf',body:{attachmentId:'file1',size:proof.length}}]}});
  const google=async(input:URL|RequestInfo,init?:RequestInit):Promise<Response>=>{
    const url=new URL(String(input));observed.push(url.pathname);
    if(url.pathname==='/token'){
      const form=init?.body as URLSearchParams;
      if(form.get('grant_type')==='authorization_code'){
        assert.equal(form.get('code_verifier')?.length,64);
        const account=form.get('code')==='wrong-provider-account'?other:mailbox;
        assert.equal(form.get('redirect_uri'),config.NEXOSS_LEXX_GMAIL_REDIRECT_URI);
        return Response.json({access_token:account,refresh_token:'fixture-refresh-secret',token_type:'Bearer',scope:GMAIL_READ_SCOPE});
      }
      assert.equal(form.get('refresh_token'),'fixture-refresh-secret');
      return Response.json({access_token:mailbox,token_type:'Bearer',scope:GMAIL_READ_SCOPE});
    }
    const token=new Headers(init?.headers).get('authorization')?.replace(/^Bearer /,'');
    if(url.pathname.endsWith('/profile'))return Response.json({emailAddress:token});
    if(url.pathname.endsWith('/labels'))return Response.json({labels:[{name:RECEIPT_LABEL,type:'user',id:'Label_7'}]});
    if(url.pathname.endsWith('/messages')){
      assert.equal(url.searchParams.get('q'),'has:attachment newer_than:180d "MK-000104"');
      assert.equal(url.searchParams.get('labelIds'),'Label_7');
      return Response.json({messages:[{id:'m1'},{id:'out'}]});
    }
    if(url.pathname.endsWith('/messages/m1'))return Response.json(message('m1','Label_7'));
    if(url.pathname.endsWith('/messages/out'))return Response.json(message('out','OtherLabel'));
    if(url.pathname.endsWith('/messages/m1/attachments/file1'))return Response.json({data:proof.toString('base64url')});
    if(url.pathname==='/revoke')return new Response('',{status:200});
    return new Response('',{status:404});
  };
  const app=express();app.use(express.json());app.use((req,_res,next)=>{
    const ctx={uid:(req.get('x-user')||'owner-a'),companyId:req.get('x-tenant')||a,
      role:req.get('x-role')||'owner',connectionString:'test-only'};
    tenantStorageContext.run(ctx as any,next);
  });
  registerLexxGmailRoutes(app,{getNeonSql:()=>sql,fetcher:google,env:config});
  const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
  const root='http://127.0.0.1:'+(server.address() as any).port+'/api/lexx/gmail';
  const post=(path:string,data:unknown,headers:Record<string,string>={})=>fetch(root+path,{method:'POST',
    headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(data)});
  try{
    assert.equal((await post('/authorize',{reviewed:true},{'x-role':'admin'})).status,403);
    const bad=await (await post('/authorize',{reviewed:true})).json() as {state:string};
    assert.equal((await post('/complete',{state:bad.state,code:'wrong-provider-account'})).status,409);
    const state=(await (await post('/authorize',{reviewed:true})).json() as {state:string}).state;
    const complete={state,code:'correct-provider-account'};
    assert.equal((await post('/complete',complete,{'x-tenant':b})).status,409);
    assert.equal((await post('/complete',complete,{'x-user':'different-owner'})).status,409);
    assert.equal((await post('/complete',complete)).status,200);
    assert.equal((await post('/complete',complete)).status,409);
    const dbRow=(await sql.query('SELECT refresh_cipher FROM nexoss_lexx_gmail_grants')).rows[0] as {refresh_cipher:string};
    assert.ok(!dbRow.refresh_cipher.includes('fixture-refresh-secret'));
    const req={query:'MK-000104'};
    const rows=await (await post('/search',req,{'x-role':'admin'})).json() as {messages:any[]};
    assert.deepEqual(rows.messages.map(m=>m.id),['m1']);
    assert.ok(!JSON.stringify(rows).includes('never return'));
    assert.equal((await post('/search',req,{'x-tenant':b})).status,409);
    assert.equal((await post('/search',req,{'x-role':'cashier'})).status,403);
    const download=await post('/attachment',{messageId:'m1',attachmentId:'file1'});
    assert.equal(download.status,200);assert.deepEqual(Buffer.from(await download.arrayBuffer()),proof);
    assert.equal((await post('/attachment',{messageId:'out',attachmentId:'file1'})).status,404);
    assert.equal((await post('/attachment',{messageId:'m1',attachmentId:'file1'},{'x-tenant':b})).status,409);
    assert.equal((await fetch(root+'/connection',{method:'DELETE',headers:{'x-role':'admin'}})).status,403);
    const deletion=await fetch(root+'/connection',{method:'DELETE'});
    assert.deepEqual(await deletion.json(),{connected:false,providerRevoked:true});
    assert.ok(observed.includes('/revoke'));
    assert.equal((await post('/search',req)).status,409);
  }finally{await new Promise<void>((res,rej)=>server.close(err=>err?rej(err):res()));await db.close();}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import pg from 'pg';
import { DELIVERY_PROOF_MAX_BYTES } from '../../src/domain/orderDeliveryProof.ts';
import { tenantStorageContext, requireTenantRole, type TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { registerCustomerOrderRoutes } from './customerOrderRoutes.ts';

const url=process.env.CONTROL_PLANE_TEST_DATABASE_URL;
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jwS0AAAAASUVORK5CYII=','base64');
// Two-page synthetic PDF with an embedded test signature marker (not a real certificate).
const header='%PDF-1.7\n';
const pages = [
 '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [7 0 R] >> >>',
 '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
 '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 5 0 R >>',
 '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 6 0 R >>',
 ...['one','two'].map(name=>{const stream=(`% Test page ${name} with signed invoice\n`).repeat(1000);return `<< /Length ${stream.length} >>\nstream\n${stream}endstream`;}),
 '<< /FT /Sig /T (Sample digital signature) /V 8 0 R >>',
 '<< /Type /Sig /ByteRange [0 10 20 30] /Contents <DEADBEEF> >>',
];
const offsets:number[]=[];
const body=pages.reduce((out,page,i)=>{
 offsets.push(out.length); return out+`${i+1} 0 obj\n${page}\nendobj\n`;
},header);
const pdf=Buffer.from(body+`xref\n0 ${pages.length+1}\n0000000000 65535 f \n`+
 offsets.map(offset=>`${String(offset).padStart(10,'0')} 00000 n \n`).join('')+
 `trailer\n<< /Size ${pages.length+1} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`);

test('private delivery evidence: two manufacturing tenants, partial and full dispatch, retry without an additional dispatch or payment', {skip:!url}, async()=>{
 const dbUrl=new URL(url!);
 assert.ok(['127.0.0.1','localhost'].includes(dbUrl.hostname)&&dbUrl.pathname==='/nexoss_test','Integration may only run on the local test database.');
 const admin=new pg.Client({connectionString:url});
 const dbA='proof_a_'+randomUUID().replace(/-/g,'');
 const dbB='proof_b_'+randomUUID().replace(/-/g,'');
 const pools=new Map<string,pg.Pool>();
 const created:string[]=[];
 let stop:(()=>Promise<void>)|undefined;
 await admin.connect();
 try{
  for(const [company,name] of [['factory-a',dbA],['factory-b',dbB]]){
   await admin.query(`CREATE DATABASE ${name}`);created.push(name);
   const scoped=new URL(url!);scoped.pathname='/'+name;
   const pool=new pg.Pool({connectionString:scoped.href});pools.set(company,pool);
   await pool.query(`CREATE TABLE sales_transactions (
    id text PRIMARY KEY,numero_factura text,cliente_rif text,cliente_nombre text,cliente_apellido text,cliente_telefono text,
    condicion_pago text,total_usd numeric,estado text,fecha timestamptz NOT NULL DEFAULT now()
   )`);
   await pool.query("INSERT INTO sales_transactions(id,numero_factura,cliente_rif,cliente_nombre,condicion_pago,total_usd,estado) VALUES ('invoice-1',$1,'J123','Cliente de prueba','credito',70,'completada'),('invoice-other','QA-OTHER','J999','Otro cliente','contado',22,'completada')",[company==='factory-a'?'QA-FIT-001':'QA-MFG-001']);
   await pool.query('CREATE TABLE control_probe(kind text PRIMARY KEY, amount numeric)');
   await pool.query("INSERT INTO control_probe VALUES ('stock',22),('cash',9),('payment',0)");
  }
  const queries=new Map([...pools].map(([company,pool])=>[company,async(q:TemplateStringsArray,...values:unknown[])=>
    (await pool.query(q.reduce((s,t,i)=>s+(i?'$'+i:'')+t,''),values)).rows
  ]));
  const app=express();app.use(express.json({limit:'25mb'}));
  app.use((req,_res,next)=>{
   // The test middleware issues synthetic authenticated contexts. Routes do not
   // treat upload request headers as identity or industry claims.
   const companyId=req.get('x-test-company')||'factory-a';
   const industryTemplate=companyId==='factory-a'?'food_manufacturing' as const:companyId==='factory-b'?'manufacturing' as const:'footwear' as const;
   const tenant={companyId,uid:'qa-user',industryTemplate,role:req.get('x-test-role')==='cashier'?'cashier' as const:'admin' as const,connectionString:'test-only'};
   (req as TenantAuthenticatedRequest).tenant=tenant;
   tenantStorageContext.run(tenant,next);
  });
  registerCustomerOrderRoutes(app,{getNeonSql:()=>queries.get(tenantStorageContext.getStore()?.companyId||'')||null,adminOnly:requireTenantRole('owner','admin')});
  const http=app.listen(0,'127.0.0.1');stop=()=>new Promise((resolve,reject)=>http.close(e=>e?reject(e):resolve()));
  await once(http,'listening');
  const orders='http://127.0.0.1:'+(http.address() as AddressInfo).port+'/api/customer-orders';
  const base=(company:string)=>({'x-test-company':company});
  const list=(company='factory-a',id='order-1')=>fetch(orders+'/'+id+'/delivery-proofs',{headers:base(company)});
  const upload=(bytes:Buffer,company='factory-a',invoice='invoice-1',headers:Record<string,string>={})=>fetch(orders+'/order-1/delivery-proofs',{
    method:'POST',headers:{...base(company),'Content-Type':'application/octet-stream','X-Nexoss-Delivery-Invoice':invoice,...headers},
    body:new Uint8Array(bytes),
  });
  const patch=(status:string,deliveredQuantity:number)=>fetch(orders+'/order-1',{
    method:'PATCH',headers:{...base('factory-a'),'Content-Type':'application/json'},
    body:JSON.stringify({status,invoiceSaleId:'invoice-1',items:[{name:'Producto ficticio',quantity:5,approvedQuantity:5,deliveredQuantity}]}),
  });
  for (const [company,pool] of pools){
   assert.equal((await fetch(orders,{headers:base(company)})).status,200);
   await pool.query(`INSERT INTO nexoss_customer_orders
    (id,order_number,customer_document,customer_name,status,items,invoice_sale_id,created_by_uid)
    VALUES ('order-1','PED-QA-001','J123','Cliente ficticio',$1,'[{"name":"Producto ficticio","quantity":5,"approvedQuantity":5}]',$2,'qa-user'),
           ('other-order','PED-QA-002','J123','Cliente ficticio','dispatched','[]','invoice-1','qa-user')`,
    [company==='factory-a'?'preparing':'dispatched',company==='factory-a'?null:'invoice-1']);
   await pool.query("INSERT INTO nexoss_client_collection_assignments(client_document,collector_uid,assigned_by_uid) VALUES ('J123','qa-collector','qa-user')");
  }

  assert.equal((await upload(png)).status,409);
  assert.equal((await upload(png,'factory-a','invoice-1',{'x-test-role':'cashier'})).status,403);
  assert.equal((await upload(png,'retail-company')).status,403);
  assert.equal((await list('retail-company')).status,403);
  assert.equal((await patch('dispatched',4)).status,409);
  const a=pools.get('factory-a')!;
  assert.equal((await a.query('SELECT count(*)::int AS n FROM nexoss_dispatch_followups')).rows[0].n,0);
  assert.equal((await patch('partial',2)).status,200);
  const snapshot=(pool:pg.Pool)=>Promise.all([
   pool.query('SELECT * FROM nexoss_customer_orders ORDER BY id'),
   pool.query('SELECT * FROM sales_transactions ORDER BY id'),
   pool.query('SELECT * FROM nexoss_dispatch_followups ORDER BY id'),
   pool.query('SELECT * FROM control_probe ORDER BY kind'),
  ]).then(results=>results.map(x=>x.rows));
  const before=await snapshot(a);
  assert.equal(before[0].find(x=>x.id==='order-1').status,'partial');
  assert.equal(before[2].length,1);
  assert.equal(+new Date(before[2][0].due_at)-+new Date(before[2][0].dispatched_at),15*86400000);
  assert.equal((await upload(png,'factory-a','invoice-other')).status,409);
  assert.equal((await upload(Buffer.from('<svg></svg>'))).status,415);
  assert.equal((await upload(Buffer.alloc(DELIVERY_PROOF_MAX_BYTES+1))).status,413);
  let res=await upload(png);
  assert.equal(res.status,201);const first=(await res.json() as any).proof;
  assert.equal(first.invoiceNumber,'QA-FIT-001');
  assert.equal(first.storedSizeBytes,png.length);
  assert.deepEqual(Object.keys(first).sort(),['id','invoiceNumber','mimeType','sizeBytes','storedSizeBytes','uploadedAt'].sort());
  res=await upload(png);assert.equal(res.status,200);assert.equal((await res.json() as any).proof.id,first.id);
  assert.deepEqual(await snapshot(a),before);
  res=await list('factory-b');assert.equal(res.status,200);assert.deepEqual((await res.json() as any).proofs,[]);
  const file=orders+'/order-1/delivery-proofs/'+first.id+'/file';
  assert.equal((await fetch(file,{headers:base('factory-b')})).status,404);
  assert.equal((await fetch(file.replace('order-1','other-order'),{headers:base('factory-a')})).status,404);
  assert.equal((await fetch(file,{headers:{...base('factory-a'),'x-test-role':'cashier'}})).status,403);
  res=await fetch(file,{headers:base('factory-a')});
  assert.equal(res.headers.get('cache-control'),'private, no-store');
  assert.match(res.headers.get('content-disposition')||'',/^attachment;.*\.png"$/);
  assert.equal(res.headers.get('x-content-type-options'),'nosniff');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),png);

  assert.equal((await patch('dispatched',5)).status,200);
  const afterFull=await snapshot(a);
  assert.equal(afterFull[0].find(x=>x.id==='order-1').status,'dispatched');
  assert.equal(afterFull[2].length,1);
  assert.equal(+new Date(afterFull[2][0].due_at),+new Date(before[2][0].due_at));
  const [whole,otherCompany]=await Promise.all([upload(pdf),upload(pdf,'factory-b')]);
  assert.equal(whole.status,201);assert.equal(otherCompany.status,201);
  const second=(await whole.json() as any).proof;
  const foreign=(await otherCompany.json() as any).proof;
  assert.equal(foreign.invoiceNumber,'QA-MFG-001');
  assert.equal(second.mimeType,'application/pdf');
  assert.equal(second.sizeBytes,pdf.length);
  assert.ok(second.storedSizeBytes<pdf.length);
  const stored=(await a.query('SELECT encoding,size_bytes,octet_length(bytes) AS stored FROM nexoss_order_delivery_proofs WHERE id=$1',[second.id])).rows[0];
  assert.deepEqual(stored,{encoding:'gzip',size_bytes:pdf.length,stored:second.storedSizeBytes});
  res=await fetch(orders+'/order-1/delivery-proofs/'+second.id+'/file',{headers:base('factory-a')});
  assert.equal(res.headers.get('content-length'),String(pdf.length));
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),pdf);
  assert.equal((await list()).status,200);
  assert.deepEqual((await (await list()).json() as any).proofs.map((p:any)=>p.id),[second.id,first.id]);
  assert.deepEqual(await snapshot(a),afterFull);
 }finally{
  await stop?.();await Promise.all([...pools.values()].map(pool=>pool.end()));
  for(const name of created)await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  await admin.end();
 }
});

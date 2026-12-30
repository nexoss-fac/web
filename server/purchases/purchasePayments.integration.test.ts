import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import pg from 'pg';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';
import { registerPurchaseInvoiceRoutes } from '../routes/purchaseInvoiceRoutes.ts';
import { purchasePaymentsEnabledForCompany } from './purchasePaymentPolicy.ts';
import { commitPurchaseInvoice } from './commitPurchaseInvoice.ts';
import { normalizePurchaseInvoiceDraft } from './purchaseInvoice.ts';
import { registerPurchasePaymentRoutes } from '../routes/purchasePaymentRoutes.ts';
import { listPurchasePayments, recordPurchasePayment, summarizePurchasePayments, validatePurchasePaymentDraft, calculatePurchasePayment, payableForInvoice } from './purchasePayments.ts';

type Query = {statement:string;values:unknown[]};
type TestDatabase = {query:(q:string,p?:unknown[])=>Promise<{rows:any[]}>;transaction:(queries:Query[])=>Promise<any[][]>;close:()=>Promise<void>};
const testUrl=process.env.CONTROL_PLANE_TEST_DATABASE_URL;
const pgliteModule=process.env.PURCHASE_PAYMENT_PGLITE_MODULE;
async function makeDatabase():Promise<TestDatabase> {
  if(testUrl) {
    const base=new URL(testUrl);
    assert.ok(['localhost','127.0.0.1'].includes(base.hostname)&&base.pathname==='/nexoss_test');
    const admin=new pg.Client({connectionString:testUrl});
    const name='purchase_pay_'+randomUUID().replace(/-/g,'');
    await admin.connect();await admin.query('CREATE DATABASE '+name);base.pathname='/'+name;
    const pool=new pg.Pool({connectionString:base.href});
    return {query:(q,p)=>pool.query(q,p),transaction:async(queries)=>{
      const client=await pool.connect();
      try{await client.query('BEGIN');const results=[];for(const q of queries)results.push((await client.query(q.statement,q.values)).rows);await client.query('COMMIT');return results;}
      catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
    },close:async()=>{await pool.end();await admin.query('DROP DATABASE '+name);await admin.end();}};
  }
  const {PGlite}=await import(pgliteModule!);
  const db=new PGlite();
  return {query:(q,p)=>db.query(q,p),transaction:(queries)=>db.transaction(async(tx:any)=>{
    const out=[];for(const q of queries)out.push((await tx.query(q.statement,q.values)).rows);
    return out;
  }),close:()=>db.close()};
}
async function fixture(db:TestDatabase, supplier:string) {
  const statements=`
    CREATE TABLE nexoss_workspace_state (id text PRIMARY KEY,state jsonb,updated_at timestamptz);
    CREATE TABLE purchase_invoices(id varchar(64) PRIMARY KEY,duplicate_key text UNIQUE,supplier_name text,supplier_tax_id text,invoice_number text,control_number text,
      issue_date date,currency text,exchange_rate numeric(14,4),grand_total numeric(16,4),status text,lines jsonb,document jsonb,
      accounting_entry_id varchar(64),created_by varchar(128),created_at timestamptz default now());
    CREATE TABLE shoe_products(id text PRIMARY KEY,stock numeric(14,4),costo numeric(14,4),clasificacion_inventario text,updated_at timestamptz);
    CREATE TABLE business_contacts(id text PRIMARY KEY,tipo text,documento text,nombre text,created_at timestamptz,updated_at timestamptz,UNIQUE(tipo,documento));
    CREATE TABLE accounting_entries (id varchar(64) PRIMARY KEY,fecha timestamptz,numero_asiento text,tipo text,origen text,origen_id text,sujeto text,rif text,
      documento text,tipo_documento text,metodo_pago text,tasa_dolar numeric,total_debe numeric,total_haber numeric,lineas jsonb,
      libro_compra_venta boolean,total_compras numeric,compras_no_gravadas numeric,compras_gravadas numeric,porcentaje_impuesto numeric,observaciones text,updated_at timestamptz);
    CREATE TABLE bank_reconciliations (id varchar(64) PRIMARY KEY,fecha varchar(20),banco varchar(100),tipo varchar(30),referencia varchar(60),descripcion text,
      monto_bs numeric,monto_usd numeric,estado_conciliacion varchar(30),vinculado_tipo varchar(50),vinculado_id varchar(64),notas text,updated_at timestamptz);
    CREATE TABLE expenses (id text PRIMARY KEY,comprobante_ref text,cuenta_origen text,cuenta_transferencia_id text)`.trim().split(';').filter(x=>x.trim());
  for(const statement of statements)await db.query(statement);
  await db.query("INSERT INTO nexoss_workspace_state VALUES('current',$1,now())",[JSON.stringify({
    accounts:[{id:'cash',nombre:'Efectivo USD',moneda:'USD',saldo:300},{id:'bank',nombre:'Provincial Bs',moneda:'Bs',saldo:200000},{id:'cashea',nombre:'Cashea',moneda:'USD',saldo:300}],
    products:[{id:'shoe',stock:10,costo:21.7}],movements:[],
  })]);
  await db.query("INSERT INTO shoe_products VALUES ('shoe',10,21.7,'Mercancía',NOW())");
  const freight={amount:30,carrier:'Transportista ficticio',reference:'ENV-001',duplicateKey:'test-freight',currency:'USD',exchangeRate:900,treatment:'capitalized_separate_payable'};
  await db.query("INSERT INTO purchase_invoices(id,supplier_name,supplier_tax_id,invoice_number,issue_date,currency,exchange_rate,grand_total,status,document) VALUES ('invoice', $1,'J-TEST','QA-01','2026-12-01','USD',900,100,'confirmed',$2)",[supplier,JSON.stringify({landedCost:freight})]);
  await db.query("INSERT INTO accounting_entries(id,origen,total_debe,total_haber) VALUES('purchase-original','purchase_invoice',117000,117000)");
  const sql=Object.assign(async(pieces:TemplateStringsArray,...values:unknown[]) => {
    const statement=pieces.reduce((out,part,i)=>out+(i?'$'+i:'')+part,'');
    return (await db.query(statement,values)).rows;
  },{query:(statement:string,values:unknown[])=>({statement,values}),transaction:(queries:Query[])=>db.transaction(queries)});
  return {getNeonSql:()=>sql as unknown as NonNullable<ReturnType<typeof import('../db.ts').getNeonSql>>,initDatabaseSchema:async()=>{},readTenantWorkspaceState:async()=>null};
}

test('default-off switch and explicit tenant allowlist',()=> {
  assert.equal(purchasePaymentsEnabledForCompany('A',{}),false);
  assert.equal(purchasePaymentsEnabledForCompany('A',{NEXOSS_PURCHASE_PAYMENTS_ENABLED:'true'}),false);
  const settings={NEXOSS_PURCHASE_PAYMENTS_ENABLED:'true',NEXOSS_PURCHASE_PAYMENTS_COMPANY_IDS:' A, B '};
  assert.equal(purchasePaymentsEnabledForCompany('A',settings),true);
  assert.equal(purchasePaymentsEnabledForCompany('C',settings),false);
});
test('payment rules clear debt at invoice rate and preserve actual paid currency',()=>{
  const draft=validatePurchasePaymentDraft({requestId:randomUUID(),invoiceId:'invoice',obligation:'supplier',accountId:'bank',amount:50,exchangeRate:950,date:'2026-12-02',reference:'TEST-99'});
  const item=payableForInvoice({id:'invoice',status:'confirmed',supplier_name:'QA',issue_date:'2026-12-01',currency:'USD',exchange_rate:900,grand_total:100},'supplier')!;
  const calc=calculatePurchasePayment(item,draft,{id:'bank',nombre:'Provincial Bs',moneda:'Bs',saldo:200000});
  assert.equal(calc.actualAccountAmount,47500);assert.equal(calc.supplierBs,45000);
  assert.deepEqual(calc.lines.map(l=>[l.cuenta,l.debe,l.haber]),[['Proveedores',45000,0],['Provincial Bs',0,47500],['Pérdida cambiaria',2500,0]]);
  assert.throws(()=>calculatePurchasePayment(item,{...draft,amount:101},{id:'bank',nombre:'Provincial Bs',moneda:'Bs',saldo:100000}),/saldo/);
  assert.throws(()=>validatePurchasePaymentDraft({...draft,date:'2026-02-31'}),/fecha/);
});

test('purchase payment route: credit, partial, cash/bank, freight, retries, duplicate, tenant and atomic rollback', {skip:!testUrl&&!pgliteModule},async()=>{
  const a=await makeDatabase(),b=await makeDatabase();
  let stop:(()=>Promise<void>)|undefined;
  try{
    const pa=await fixture(a,'Proveedor A'),pb=await fixture(b,'Proveedor B');
    const app=express();app.use(express.json());
    app.use((req,_res,next)=>tenantStorageContext.run({
      companyId:req.get('x-company')||'tenant-a', uid:'admin-test',
      role:req.get('x-role')==='cashier'?'cashier':'owner',
      industryTemplate:req.get('x-industry')==='health'?'health':'footwear',
    },next));
    const choose=(id:string)=>id==='tenant-a'?pa:pb;
    let enabled=true;
    registerPurchasePaymentRoutes(app,(_req,_res,next)=>next(),{
      enabled:()=>enabled,
      list:(id,q)=>listPurchasePayments(id,q,choose(id)),
      summary:(id,month)=>summarizePurchasePayments(id,month,choose(id)),
      record:(tenant,body)=>recordPurchasePayment(tenant,body,choose(tenant.companyId))
    });
    registerPurchaseInvoiceRoutes(app,(_req,_res,next)=>next(),input=>commitPurchaseInvoice(input,choose(tenantStorageContext.getStore()!.companyId)),()=>enabled);
    const server=app.listen(0,'127.0.0.1');
    await new Promise<void>((res,rej)=>{server.once('listening',res);server.once('error',rej);});
    stop=()=>new Promise((res,rej)=>server.close(error=>error?rej(error):res()));
    const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/purchases/payments';
    const input=(overrides:any={})=>({requestId:randomUUID(),invoiceId:'invoice',obligation:'supplier',accountId:'cash',amount:20,exchangeRate:950,date:'2026-12-02',reference:randomUUID(),...overrides});
    const pay=(body:any,headers:any={})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
    const list=(company='tenant-a')=>fetch(url,{headers:{'x-company':company}}).then(r=>r.json()) as Promise<any>;
    const snapshot=async(db:TestDatabase)=>{
      const [state]= (await db.query("SELECT state FROM nexoss_workspace_state WHERE id='current'")).rows;
      return {accounts:state.state.accounts.map((a:any)=>a.saldo),products:state.state.products,
        payments:Number((await db.query('SELECT count(*) FROM purchase_invoice_payments')).rows[0].count),
        journal:Number((await db.query('SELECT count(*) FROM accounting_entries')).rows[0].count),
        bank:Number((await db.query('SELECT count(*) FROM bank_reconciliations')).rows[0].count),
        expenses:Number((await db.query('SELECT count(*) FROM expenses')).rows[0].count)};
    };
    enabled=false;assert.equal((await pay(input())).status,403);
    assert.equal((await fetch(url+'/status').then(r=>r.json()) as any).enabled,false);enabled=true;
    assert.equal((await pay(input(),{'x-role':'cashier'})).status,403);
    assert.equal((await pay(input(),{'x-industry':'health'})).status,403);
    const before=await list(), beforeB=await list('tenant-b');
    assert.deepEqual(before.obligations.map((x:any)=>[x.kind,x.balance]),[['supplier',100],['freight',30]]);
    assert.deepEqual(beforeB.obligations.map((x:any)=>x.name),['Proveedor B','Transportista ficticio']);
    const first=input({reference:'cash-test-1'});
    const response=await pay(first);const result=await response.json() as any;
    assert.equal(response.status,201,result.error);
    const after=await snapshot(a);
    assert.deepEqual(after,{accounts:[280,200000,300],products:[{id:'shoe',stock:10,costo:21.7}],payments:1,journal:2,bank:0,expenses:0});
    assert.equal((await pay(first)).status,200);
    assert.equal((await pay(input({reference:'cash test 1'}))).status,409);
    assert.equal((await pay({...first,amount:19})).status,409);
    assert.deepEqual(await snapshot(a),after);
    const second=await pay(input({accountId:'bank',amount:30,reference:'BANK-TEST-1'}));
    assert.equal(second.status,201,JSON.stringify(await second.json()));
    await assert.rejects(a.query("INSERT INTO expenses VALUES('late-exp','bank test 1','Provincial Bs','bank')"), /comprobante ya está registrado/);
    const current=await list();
    assert.deepEqual(current.obligations.map((x:any)=>[x.kind,x.balance]),[['supplier',50],['freight',30]]);
    const third=await pay(input({obligation:'freight',amount:30,reference:'FREIGHT-TEST'}));assert.equal(third.status,201,JSON.stringify(await third.json()));
    const freightEntry=(await a.query("SELECT lineas,libro_compra_venta FROM accounting_entries WHERE sujeto='Transportista ficticio'")).rows[0];
    assert.equal(freightEntry.lineas[0].cuenta,'Cuentas por Pagar');assert.equal(freightEntry.libro_compra_venta,false);
    const raced=await Promise.all([pay(input({amount:50,reference:'last-1'})),pay(input({amount:50,reference:'last-2'}))]);
    assert.deepEqual(raced.map(r=>r.status).sort(),[201,409]);
    assert.deepEqual((await list()).obligations.map((x:any)=>x.balance),[0,0]);
    assert.equal((await snapshot(a)).journal,5);
    assert.equal((await snapshot(a)).bank,1);
    assert.equal((await snapshot(a)).expenses,0);
    assert.equal((await snapshot(b)).payments,0);
    await b.query("CREATE FUNCTION suppress_journal() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.origen='purchase_payment' THEN RETURN NULL; END IF; RETURN NEW; END$$");
    await b.query("CREATE TRIGGER suppress_payment BEFORE INSERT ON accounting_entries FOR EACH ROW EXECUTE FUNCTION suppress_journal()");
    const beforeFail=await snapshot(b);
    assert.equal((await pay(input(),{'x-company':'tenant-b'})).status,409);
    assert.deepEqual(await snapshot(b),beforeFail);
    await b.query("DROP TRIGGER suppress_payment ON accounting_entries");
    await b.query("INSERT INTO expenses VALUES('exp','EVIDENCE-9','Provincial Bs','bank')");
    const existing=await pay(input({accountId:'bank',reference:'evidence9'}),{'x-company':'tenant-b'});
    assert.equal(existing.status,409);
    const retry=await pay(input(),{'x-company':'tenant-b'});assert.equal(retry.status,201,JSON.stringify(await retry.json()));
    assert.equal((await snapshot(b)).payments,1);
    // Full linked flow: actual purchase endpoint creates landedCost metadata, then
    // the payment endpoint clears the two obligations without touching inventory.
    const purchaseBody={
      draft:normalizePurchaseInvoiceDraft({documentType:'factura',supplierName:'Proveedor compra nueva',supplierTaxId:'J-FICTICIO',
        invoiceNumber:'QA-NUEVA',issueDate:'2026-12-02',currency:'USD',grandTotal:217,
        lines:[{description:'Calzado ficticio',quantity:10,unit:'par',unitCost:21.7,
          lineTotal:217,taxAmount:0,inventoryClassification:'Mercancía'}]}),
      mappings:[{productId:'shoe',unitFactor:1}],exchangeRate:950,
      landedFreight:{amount:30,carrier:'Transportista compra nueva',reference:'QA-FLETE-NUEVO'},
    };
    const purchaseUrl=url.replace('/payments','/confirm');
    const confirmCompra=()=>fetch(purchaseUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(purchaseBody)});
    enabled=false;assert.equal((await confirmCompra()).status,403);enabled=true;
    const newlyCreated=await confirmCompra();
    const newPurchase=await newlyCreated.json() as any;
    assert.equal(newlyCreated.status,201,newPurchase.error);
    assert.deepEqual([newPurchase.grandTotal,newPurchase.freight,newPurchase.totalAcquisition],[217,30,247]);
    const newInvId=newPurchase.invoiceId;
    const check=(await list()).obligations.filter((o:any)=>o.invoiceId===newInvId);
    assert.deepEqual(check.map((o:any)=>[o.kind,o.balance]),[['supplier',217],['freight',30]]);
    const newStock=(await a.query("SELECT stock::text,costo::text FROM shoe_products WHERE id='shoe'")).rows[0];
    assert.deepEqual(newStock,{stock:'20.0000',costo:'23.2000'});
    assert.equal((await pay(input({invoiceId:newInvId,amount:100,accountId:'cash',reference:'QA-SUPPLIER-NEW-1'}))).status,201);
    assert.equal((await pay(input({invoiceId:newInvId,amount:117,accountId:'bank',reference:'QA-SUPPLIER-NEW-2'}))).status,201);
    assert.equal((await pay(input({invoiceId:newInvId,obligation:'freight',amount:30,accountId:'cash',reference:'QA-FREIGHT-NEW'}))).status,201);
    assert.deepEqual((await list()).obligations.filter((o:any)=>o.invoiceId===newInvId).map((o:any)=>o.balance),[0,0]);
    assert.deepEqual((await a.query("SELECT stock::text,costo::text FROM shoe_products WHERE id='shoe'")).rows[0],newStock);
    assert.equal((await snapshot(a)).expenses,0);
    const monthSummary=await fetch(url+'/summary?month=2026-12').then(r=>r.json()) as any;
    assert.deepEqual([monthSummary.count,monthSummary.bs,monthSummary.usd],[7,139650,230]);
    const otherMonth=await fetch(url+'/summary?month=2026-11').then(r=>r.json()) as any;
    assert.deepEqual([otherMonth.count,otherMonth.bs,otherMonth.usd],[0,0,0]);
    const secondTenant=await fetch(url+'/summary?month=2026-12',{headers:{'x-company':'tenant-b'}}).then(r=>r.json()) as any;
    assert.deepEqual([secondTenant.count,secondTenant.bs,secondTenant.usd],[1,0,20]);
  }finally{await stop?.();await b.close();await a.close();}
});

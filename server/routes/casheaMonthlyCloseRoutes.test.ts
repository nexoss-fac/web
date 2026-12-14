import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { once } from 'node:events';
import { closeEvidence, recordClose, CloseConflict } from '../banking/casheaMonthlyCloseStore.ts';
import type { CasheaQuery } from '../banking/casheaQuotaLink.ts';
import { registerCasheaMonthlyCloseRoutes } from './casheaMonthlyCloseRoutes.ts';
import { requireTenantRole, tenantStorageContext, type TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';

const pdf=Buffer.from('%PDF-1.4\n%%EOF\n');
const receipt=Buffer.from('%PDF-1.4\n%receipt\n%%EOF\n');
const example={period:'2025-11',receivable:232.68,serviceNet:-91.04,incidents:0,adjustments:-15.01,settlement:126.63,
  movementId:'bank-demo',bank:'BNC',reference:'000123',depositDate:'2025-12-07',rate:936.3518,
  invoice:'000123456',issueDate:'2025-12-07',entry:'AS-000001',pdfName:'comision.pdf',pdfBase64:pdf.toString('base64'), receiptName:'comprobante.pdf', receiptBase64:receipt.toString('base64')};
function memory(){
  const records=new Map<string,{snapshot:any;pdf_name:string;pdf:Buffer;receipt:Buffer;receipt_name:string;hash:string}>();
  let writes=0;
  let bankCount=1, invoices=1;
  const query:CasheaQuery=async(sql,args=[])=>{
    if(sql.startsWith('SELECT request_hash'))return {rows:records.has(args[0])?[{request_hash:records.get(args[0])!.hash}]:[]};
    if(sql.startsWith('SELECT id FROM bank_reconciliations'))return {rows:Array.from({length:bankCount},(_,i)=>({id:i?'duplicate':'bank-demo'}))};
    if(sql.startsWith('SELECT id FROM accounting_entries'))return {rows:Array.from({length:invoices},()=>({id:'entry-demo'}))};
    if(sql.startsWith('INSERT INTO cashea_monthly_closes')) {
      ++writes;
      records.set(args[0],{snapshot:JSON.parse(args[4]),pdf_name:args[5],pdf:args[6],hash:args[7],receipt_name:args[9],receipt:args[10]});
      return {rows:[{period:args[0]}]};
    }
    const r=records.get(args[0]);
    if(sql.startsWith('SELECT receipt AS pdf'))return {rows:r?[{pdf:r.receipt}]:[]};
    if(sql.startsWith('SELECT pdf FROM'))return {rows:r?[{pdf:r.pdf}]:[]};
    if(sql.startsWith('SELECT other.period')) return {rows:r?[{period:args[0],snapshot:r.snapshot,pdf_name:r.pdf_name,receipt_name:r.receipt_name,bank_current:true,invoice_current:true}]:[]};
    throw Error('Unexpected SQL: '+sql);
  };
  return {query,records,writes:()=>writes,setBank:(n:number)=>{bankCount=n;},setInvoices:(n:number)=>{invoices=n;}};
}
test('valida neto, fechas, conversión a centavos y soporte PDF limitado',()=>{
  const yes=closeEvidence(example)!;
  assert.ok(yes);assert.equal(yes.summary.expectedCents,11857023);assert.equal(yes.summary.depositDate,'2025-12-07');
  for(const invalid of [
    {...example,settlement:126.64},{...example,pdfBase64:Buffer.from('<html>no es PDF</html>').toString('base64')},
    {...example,pdfName:'../comision.pdf'},{...example,receiptBase64:example.pdfBase64},{...example,receiptBase64:undefined},{...example,depositDate:'2025-02-30'},{...example,rate:936.35189},
    {...example,reference:'CASHEA-X'},{...example,issueDate:'2025-10-07'},
  ])assert.equal(closeEvidence(invalid),null);
});
test('guarda vínculo y PDF una sola vez; no permite sobrescribir el período',async()=>{
  const m=memory();const valid=closeEvidence(example)!;
  assert.equal((await recordClose(m.query,valid,'a')).period,example.period);
  await recordClose(m.query,valid,'a');assert.equal(m.writes(),1);
  assert.deepEqual(m.records.get(example.period)?.pdf,pdf);
  await assert.rejects(()=>recordClose(m.query,closeEvidence({...example,pdfName:'otro.pdf'})!,'a'),CloseConflict);
});
test('rechaza depósitos duplicados y facturas inexistentes sin escribir',async()=>{
  const m=memory();m.setBank(2);
  await assert.rejects(()=>recordClose(m.query,closeEvidence(example)!,'a'),/depósito debe existir una sola vez/);
  m.setBank(1);m.setInvoices(0);
  await assert.rejects(()=>recordClose(m.query,closeEvidence(example)!,'a'),/no coinciden/);
  assert.equal(m.writes(),0);
});
test('HTTP: reabre el cierre, descarga como adjunto privado y rechaza otro tenant u otro rol',async()=>{
  const app=express();app.use(express.json());
  app.use((req,res,next)=>{
    const cfg={uid:'demo',companyId:req.headers['x-company-id']==='other'?'00000000-0000-4000-8000-000000000000':MAKD_CREDIT_COMPANY_ID,
      role:req.headers['x-role']==='cashier'?'cashier' as const:'owner' as const,industryTemplate:'footwear' as const,connectionString:'synthetic-db'};
    (req as TenantAuthenticatedRequest).tenant=cfg;tenantStorageContext.run(cfg,next);
  });
  const m=memory();
  registerCasheaMonthlyCloseRoutes(app,requireTenantRole('owner','admin'),async()=>{},async(db,_write,action)=>{
    assert.equal(db,'synthetic-db');return action(m.query);
  });
  const s=app.listen(0,'127.0.0.1');await once(s,'listening');
  const {port}=s.address() as {port:number};
  const URL='http://127.0.0.1:'+port+'/api/bank-reconciliations/cashea-monthly-close/'+example.period;
  try{
    const post=await fetch(URL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(example)});
    assert.equal(post.status,200);
    const reopened=await fetch(URL);const meta=await reopened.json();
    assert.equal(meta.close.period,example.period);assert.ok(!('pdf' in meta.close));
    const file=await fetch(URL+'/pdf');assert.equal(file.status,200);assert.match(file.headers.get('content-disposition')||'',/^attachment/);
    assert.equal(file.headers.get('x-content-type-options'),'nosniff');assert.deepEqual(Buffer.from(await file.arrayBuffer()),pdf);
    assert.deepEqual(Buffer.from(await (await fetch(URL+'/receipt')).arrayBuffer()),receipt);
    assert.equal((await fetch(URL+'/receipt',{headers:{'X-Company-Id':'other'}})).status,403);
    assert.equal((await fetch(URL+'/pdf',{headers:{'X-Company-Id':'other'}})).status,403);
    assert.equal((await fetch(URL,{headers:{'X-Role':'cashier'}})).status,403);
  }finally{await new Promise<void>((resolve,reject)=>s.close(e=>e?reject(e):resolve()));}
});

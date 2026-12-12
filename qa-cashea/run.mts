import { MAKD_CREDIT_COMPANY_ID } from '../src/domain/makdCreditCompany.ts';
import assert from 'node:assert/strict';
import express from 'express';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { registerCasheaQuotaRoutes } from '../server/routes/casheaQuotaRoutes.ts';
import { requireTenantRole, tenantStorageContext } from '../server/multiempresa/companyAccess.ts';

const dependency = async (name: string, entry: string, root?: string) =>
  import(root ? new URL('file://' + root.replace(/\/$/, '') + '/' + name + '/' + entry).href : name);
const browserModules = process.env.CASHEA_QA_BROWSER_MODULES;
const pgModules = process.env.CASHEA_QA_PG_MODULES;
const { default: chromium } = await dependency('@sparticuz/chromium', 'build/index.js', browserModules);
const { default: puppeteer } = await dependency('puppeteer-core', 'lib/puppeteer/puppeteer-core.js', browserModules);
const { PGlite } = await dependency('@electric-sql/pglite', 'dist/index.js', pgModules);

const databases = { [MAKD_CREDIT_COMPANY_ID]: new PGlite(), 'test-other': new PGlite() };
for (const db of Object.values(databases)) await db.exec(`
 CREATE TABLE sales_transactions (id text PRIMARY KEY, numero_factura text, fecha timestamptz DEFAULT '2026-10-01T12:00:00Z', cliente_nombre text DEFAULT 'Cliente ficticio',
   estado text DEFAULT 'completada', pagos jsonb, total_usd numeric DEFAULT 45, total_cashea_pendiente_usd numeric, estado_cashea text DEFAULT 'pendiente_banco', cashea_abonos jsonb DEFAULT '[]');
 CREATE TABLE bank_reconciliations (id text PRIMARY KEY, fecha text, banco text DEFAULT 'BNC', tipo text DEFAULT 'credito_ingreso',
   referencia text, descripcion text DEFAULT 'Liquidación Cashea Excel', monto_bs numeric(14,2), monto_usd numeric, estado_conciliacion text DEFAULT 'pendiente',
   vinculado_tipo text, vinculado_id text, notas text, updated_at timestamptz DEFAULT NOW());
`);
const db=databases[MAKD_CREDIT_COMPANY_ID];
const payments=JSON.stringify([{id:'c',cuenta:'Cashea',monto_equivalente_usd:27,estado_liquidacion:'pendiente_banco'},
  {id:'cash',cuenta:'Efectivo USD',monto_equivalente_usd:18,estado_liquidacion:'liquidado_inmediato'}]);
const addSale=async (id:string, invoice:string)=>db.query('INSERT INTO sales_transactions(id,numero_factura,pagos,total_cashea_pendiente_usd) VALUES($1,$2,$3,27)',[id,invoice,payments]);
const addBank=async(id:string, ref:string, invoice:string, usd:number, quota:string, order='ORDER-8')=>db.query(`INSERT INTO bank_reconciliations(id,fecha,referencia,monto_bs,monto_usd,notas) VALUES ($1,'2026-11-10',$2,4500.11,$3,$4)`,
  [id,ref,usd,'CASHEA_EXCEL_ROW:'+JSON.stringify({factura:invoice,cuota:quota,orden:order,fechaTransaccion:'2026-11-10 13:00',montoAsignado:usd,montoVES:4500.11,tasaCambio:900.022,cuenta:'BNC'})+' | Nota histórica']);
await addSale('sale-8','QA-008');
await addSale('sale-9','QA-009');
await addSale('sale-9bis','QA-009');
await addBank('b1','00765','#QA-008',5,'1');
await addBank('b2','00766','#QA-008',22,'2,3');
await addBank('ambig','00767','#QA-009',5,'1','ORDER-9');
await addBank('dup','00800','#QA-008',5,'3');
await addBank('dup-2','00800','#QA-008',5,'3');
await addBank('zero','00900','#QA-008',5,'0');
const app=express();app.use(express.json());
app.use('/api',(req:any,_res,next)=>{
 const companyId=req.get('X-Company-Id')||MAKD_CREDIT_COMPANY_ID, role=req.get('X-QA-Role')||'owner';
 const tenant={companyId,role,uid:'qa-owner',industryTemplate:'footwear',connectionString:companyId};
 req.tenant=tenant; tenantStorageContext.run(tenant as any,next);
});
registerCasheaQuotaRoutes(app, requireTenantRole('owner','admin'), async (connection, _write, run) => {
 const isolated=databases[connection as keyof typeof databases];
 return isolated.transaction(tx=>run((q,p)=>tx.query(q,p)));
});
const state = async () => ({
 bankMovements:(await db.query('SELECT * FROM bank_reconciliations ORDER BY id')).rows.map((m:any)=>({...m,monto_bs:Number(m.monto_bs),monto_usd:Number(m.monto_usd)})),
 sales:(await db.query('SELECT * FROM sales_transactions ORDER BY id')).rows.map((s:any)=>({...s,total_cashea_pendiente_usd:Number(s.total_cashea_pendiente_usd),total_usd:Number(s.total_usd)})),
});
app.get('/fixture/state',async (_req,res)=>res.json(await state()));
const out=await build({entryPoints:['qa-cashea/fixture.tsx'],bundle:true,write:false,jsx:'automatic',define:{'import.meta.env.VITE_NEXOSS_LOCAL_ONLY':'false'},plugins:[{name:'mock-store',setup(b){
 b.onResolve({filter:/context\/StoreContext$/},()=>({path:process.cwd()+'/qa-cashea/StoreStub.ts'}));
}}]});
app.get('/fixture',(_req,res)=>res.send('<div id="root"></div><script src="/fixture.js"></script>'));
app.get('/fixture.js',(_req,res)=>res.type('js').send(out.outputFiles[0].text));
const server=createServer(app); await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
const origin='http://127.0.0.1:'+(server.address() as any).port;
const bank=()=>db.query('SELECT count(*)::int AS n, SUM(monto_bs) AS total FROM bank_reconciliations');
const original=(await bank()).rows;
const body={companyId:MAKD_CREDIT_COMPANY_ID,saleId:'sale-8',order:'ORDER-8',date:'2026-11-10',reference:'00765',amountBs:'4500,11',mode:'preview'};
const api=async(id:string,p:Record<string,any>={},headers:Record<string,string>={})=>{
 const r=await fetch(origin+'/api/bank-reconciliations/'+id+'/cashea-quota',{method:'POST',headers:{'Content-Type':'application/json','X-Company-Id':MAKD_CREDIT_COMPANY_ID,...headers},body:JSON.stringify({...body,...p})});
 return {status:r.status,result:await r.json()};
};
let browser;
try {
 assert.equal((await api('b1',{}, {'X-QA-Role':'cashier'})).status,403);
 assert.equal((await api('b1',{companyId:'test-other'}, {'X-Company-Id':'test-other'})).status,403);
 assert.equal((await api('b1',{}, {'X-Company-Id':'test-other'})).status,403);
 assert.equal((await api('b1',{amountBs:'4500,10'})).status,409);
 assert.equal((await api('ambig',{saleId:'sale-9',reference:'00767',order:'ORDER-9'})).status,409);
 assert.equal((await api('dup',{reference:'00800'})).status,409);
 assert.equal((await api('zero',{reference:'00900'})).status,409);
 assert.equal((await api('b1',{mode:'apply',expectedRemaining:26,confirmedOrder:true})).status,409);
 assert.equal((await api('b1')).result.remaining,22);
 assert.equal((await state()).sales[0].total_cashea_pendiente_usd,27);
 const noteBefore=(await state()).bankMovements.find((r:any)=>r.id==='b1').notas;
 await db.exec("ALTER TABLE bank_reconciliations ADD CONSTRAINT qa_rollback CHECK (id <> 'b1' OR estado_conciliacion <> 'conciliado')");
 assert.equal((await api('b1',{mode:'apply',expectedRemaining:27,confirmedOrder:true})).status,503);
 await db.exec('ALTER TABLE bank_reconciliations DROP CONSTRAINT qa_rollback');
 assert.equal((await state()).sales[0].total_cashea_pendiente_usd,27);

 browser=await puppeteer.launch({args:chromium.args,executablePath:await chromium.executablePath(),headless:true});
 const page=await browser.newPage();
 await page.setViewport({width:390,height:800});
 page.on('pageerror',console.error);
 await page.goto(origin+'/fixture');
 await page.waitForFunction(()=>document.body.innerText.includes('Vincular cuota existente'));
 const button=async(text:string)=>page.evaluate((t)=>{const btn=[...document.querySelectorAll('button')].find(e=>e.textContent?.trim()===t);if(!btn)throw new Error(t);btn.click();},text);
 await page.evaluate(()=>{
   const row=[...document.querySelectorAll('tr')].find(e=>e.textContent?.includes('00767'))!;
   row.querySelector('button')!.click();
 });
 await page.waitForFunction(()=>document.body.innerText.includes('No hay una coincidencia única'));
 await button('Cerrar');
 await page.evaluate(()=>{
   const row=[...document.querySelectorAll('tr')].find(e=>e.textContent?.includes('00765'));
   if (!row) throw Error('Missing bank row');
   const b=[...row.querySelectorAll('button')].find(e=>e.textContent?.includes('Vincular cuota existente'));
   if (!b) throw Error('Missing quota button');
   b.click();
 });
 const labels=await page.$$('[role=dialog] input');
 await labels[0].type('ORDER-8');await labels[1].type('00765');
 await page.$eval('[role=dialog] input[type=date]', (el:any)=>{
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,'2026-11-10');
  el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));
 });
 await labels[3].type('4500,11');
 await button('Ver saldo antes de aplicar');
 await page.waitForFunction(()=>document.body.innerText.includes('US$22.00'));
 assert.equal((await state()).sales[0].total_cashea_pendiente_usd,27);
 await button('Confirmar vínculo');
 await page.waitForFunction(()=>document.body.innerText.includes('Saldo pendiente: US$22.00'));
 let current=await state();
 assert.equal(current.sales[0].total_cashea_pendiente_usd,22);
 assert.equal(current.sales[0].pagos[0].estado_liquidacion,'pendiente_banco');
 assert.equal(current.bankMovements.find((r:any)=>r.id==='b1').notas,noteBefore);
 assert.equal(current.bankMovements.find((r:any)=>r.id==='b1').vinculado_tipo,'cuota_cashea');
 const replay=await api('b1',{mode:'apply',confirmedOrder:true,expectedRemaining:27});
 assert.equal(replay.result.alreadyApplied,true);
 assert.equal((await state()).sales[0].cashea_abonos.length,1);
 const end=await api('b2',{reference:'00766',mode:'apply',confirmedOrder:true,expectedRemaining:22});
 assert.equal(end.result.remaining,0);
 current=await state();
 assert.equal(current.sales[0].pagos[0].estado_liquidacion,'conciliado_en_banco');
 assert.equal(current.sales[0].pagos[1].estado_liquidacion,'liquidado_inmediato');
 assert.equal(current.bankMovements.find((r:any)=>r.id==='ambig').estado_conciliacion,'pendiente');
 assert.deepEqual((await bank()).rows,original);
 console.log('OK: pantalla móvil, previsualización sin escritura, parcial 27→22, pago final 22→0, repetición, rollback, empresa ajena, iniciales, montos errados, duplicados y ambigüedad. El banco conserva exactamente el mismo número de movimientos y el mismo monto.');
}finally{
 await browser?.close();
 await new Promise<void>(res=>server.close(()=>res()));
 await Promise.all(Object.values(databases).map(d=>d.close()));
}

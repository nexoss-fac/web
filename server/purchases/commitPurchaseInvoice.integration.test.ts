import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import express from 'express';
import { commitPurchaseInvoice } from './commitPurchaseInvoice.ts';
import { normalizePurchaseInvoiceDraft } from './purchaseInvoice.ts';
import { purchaseConfirmationForCompany, registerPurchaseInvoiceRoutes } from '../routes/purchaseInvoiceRoutes.ts';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';

import { commitPurchaseInvoice as commitLegacyPurchaseInvoice } from './commitPurchaseInvoiceLegacy.ts';

test('only the authorized Fitgurt company gets the corrected route', () => {
  assert.equal(purchaseConfirmationForCompany('d20b38eb-6cea-4b5f-85f1-b89b084e3a44'), commitPurchaseInvoice);
  assert.equal(purchaseConfirmationForCompany('2fcf8bfc-4bdb-4356-ad7b-2c6665f5542d'), commitLegacyPurchaseInvoice);
  assert.equal(purchaseConfirmationForCompany('fitgurt'), commitLegacyPurchaseInvoice);
  assert.equal(purchaseConfirmationForCompany(''), commitLegacyPurchaseInvoice);
});

const dbUrl=process.env.CONTROL_PLANE_TEST_DATABASE_URL;
test('purchase confirmation uses exact versions and authoritative stock, once, without partial writes', {skip:!dbUrl}, async()=>{
  const base=new URL(dbUrl!);
  assert.ok(['localhost','127.0.0.1'].includes(base.hostname)&&base.pathname==='/nexoss_test');
  const admin=new pg.Client({connectionString:dbUrl});
  const name='purchase_stock_'+randomUUID().replace(/-/g,'');
  await admin.connect();
  let pool: pg.Pool|undefined;
  let stop:(()=>Promise<void>)|undefined;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    base.pathname='/'+name;
    pool=new pg.Pool({connectionString:base.href});
    const exec=(q:string,p?:unknown[])=>pool!.query(q,p);
    await exec(`
      CREATE TABLE nexoss_workspace_state (id text PRIMARY KEY,state jsonb,updated_at timestamptz);
      CREATE TABLE shoe_products (id text PRIMARY KEY,stock numeric(14,4),costo numeric(14,4),clasificacion_inventario text,updated_at timestamptz);
      CREATE TABLE business_contacts (id text PRIMARY KEY,tipo text,documento text,nombre text,created_at timestamptz,updated_at timestamptz, UNIQUE(tipo,documento));
      CREATE TABLE accounting_entries (
        id text PRIMARY KEY,fecha timestamptz,numero_asiento text,tipo text,origen text,origen_id text,sujeto text,rif text,
        documento text,tipo_documento text,metodo_pago text,tasa_dolar numeric,total_debe numeric,total_haber numeric,lineas jsonb,
        libro_compra_venta boolean,total_compras numeric,compras_no_gravadas numeric,compras_gravadas numeric,
        porcentaje_impuesto numeric,observaciones text,updated_at timestamptz
      );
    `);
    await exec(`INSERT INTO nexoss_workspace_state VALUES ('current',$1,'2026-12-08 19:01:00.850896Z')`,
      [JSON.stringify({products:[{id:'milk',nombre:'Leche ficticia',sku:'TEST-01',stock:41,costo:9,activo:true},
        {id:'sugar',nombre:'Azúcar ficticia',stock:3,costo:2,activo:true}],movements:[]})]);
    await exec(`INSERT INTO shoe_products VALUES
      ('milk',0,2,'Materia prima','2026-12-08 19:00:50.221567Z'),('sugar',3,2,'Materia prima','2026-12-08 19:00:50.881567Z')`);
    assert.equal((await exec(`SELECT date_trunc('milliseconds',updated_at)<>updated_at AS micros
      FROM nexoss_workspace_state WHERE id='current'`)).rows[0].micros,true);

    let canonicalRace=false, workspaceRace=false;
    const sql=async (pieces:TemplateStringsArray,...values:unknown[])=>{
      const statement=pieces.reduce((out,part,i)=>out+(i?'$'+i:'')+part,'');
      if(statement.includes('WITH lock_key AS')){
        if(canonicalRace) {canonicalRace=false;await exec("UPDATE shoe_products SET stock=7 WHERE id='sugar'");}
        if(workspaceRace) {workspaceRace=false;await exec("UPDATE nexoss_workspace_state SET updated_at=clock_timestamp() WHERE id='current'");}
      }
      return (await exec(statement,values)).rows;
    };
    const app=express();app.use(express.json());
    app.use((req,_res,next)=>tenantStorageContext.run({
      companyId:'fitgurt-test',uid:'admin-test',role:req.get('x-test-role')==='cashier'?'cashier':'owner',industryTemplate:req.get('x-test-industry')==='footwear'?'footwear':'food_manufacturing'
    },next));
    registerPurchaseInvoiceRoutes(app,(_req,res,next)=>{
      if(tenantStorageContext.getStore()?.role!=='owner') {res.sendStatus(403);return;}
      next();
    },input=>commitPurchaseInvoice(input,{
      getNeonSql:()=>sql as unknown as NonNullable<ReturnType<typeof import('../db.ts').getNeonSql>>,
      initDatabaseSchema:async()=>{},
      readTenantWorkspaceState:async()=>null,
    }),()=>true);
    const server=app.listen(0,'127.0.0.1');
    stop=()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
    await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
    const endpoint='http://127.0.0.1:'+((server.address() as {port:number}).port)+'/api/purchases/confirm';
    const line=(quantity:number,unitCost:number)=>({description:'Insumo ficticio',quantity,unit:'paquetes',unitCost,taxRate:0,
      taxableBase:quantity*unitCost,taxAmount:0,lineTotal:quantity*unitCost,inventoryClassification:'Materia prima'});
    const body=(invoiceNumber:string,second=false)=>({
      draft:normalizePurchaseInvoiceDraft({documentType:'factura',supplierName:'Proveedor de Prueba C.A.',supplierTaxId:'J-12345678-9',
        invoiceNumber,issueDate:'2026-12-08',currency:'USD',grandTotal:second?50:42,lines:[line(12,3.5),...(second?[line(4,2)]:[])]}),
      mappings:[{productId:'milk',unitFactor:1},...(second?[{productId:'sugar',unitFactor:1}]:[])],
      exchangeRate:900,
    });
    const confirm=(input:unknown,role='owner',industry='food_manufacturing')=>fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','x-test-role':role,'x-test-industry':industry},body:JSON.stringify(input)});
    const counts=async()=>({
      purchases:Number((await exec('SELECT count(*) AS n FROM purchase_invoices')).rows[0].n),
      entries:Number((await exec('SELECT count(*) AS n FROM accounting_entries')).rows[0].n),
      movements:(await exec("SELECT state FROM nexoss_workspace_state WHERE id='current'")).rows[0].state.movements,
      stocks:(await exec('SELECT id,stock::text AS stock,costo::text AS costo FROM shoe_products ORDER BY id')).rows,
    });
    assert.equal((await confirm(body('QA-01'),'cashier')).status,403);
    const first=await confirm(body('QA-01'));const result=await first.json() as {error?:string;productsUpdated?:number};
    assert.equal(first.status,201,result.error);assert.equal(result.productsUpdated,1);
    assert.equal((await confirm(body('QA-01'))).status,409);
    const done=await counts();
    assert.deepEqual([done.purchases,done.entries,done.movements.length],[1,1,1]);
    assert.deepEqual([done.movements[0].stock_anterior,done.movements[0].stock_nuevo],[0,12]);
    assert.deepEqual(done.stocks,[{id:'milk',stock:'12.0000',costo:'3.5000'},{id:'sugar',stock:'3.0000',costo:'2.0000'}]);
    const nextState=(await exec("SELECT state FROM nexoss_workspace_state WHERE id='current'")).rows[0].state;
    assert.equal(nextState.products[0].stock,12);assert.equal(nextState.products[0].clasificacion_inventario,'Materia prima');

    canonicalRace=true;
    const raced=await confirm(body('QA-02',true));
    assert.equal(raced.status,409);
    const afterRace=await counts();
    assert.deepEqual([afterRace.purchases,afterRace.entries,afterRace.movements.length],[1,1,1]);
    assert.deepEqual(afterRace.stocks,[done.stocks[0],{id:'sugar',stock:'7.0000',costo:'2.0000'}]);

    workspaceRace=true;
    assert.equal((await confirm(body('QA-03',true))).status,409);
    assert.deepEqual(await counts(),afterRace);

    // A database-side partial update (BEFORE trigger suppressing one stock row) must roll back every write.
    await exec(`CREATE FUNCTION skip_sugar() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.id='sugar' THEN RETURN NULL; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_skip_sugar BEFORE UPDATE ON shoe_products FOR EACH ROW EXECUTE FUNCTION skip_sugar();`);
    assert.equal((await confirm(body('QA-04',true))).status,409);
    assert.deepEqual(await counts(),afterRace);

    await exec('DROP TRIGGER test_skip_sugar ON shoe_products');
    const retry=await confirm(body('QA-04',true));assert.equal(retry.status,201);
    assert.deepEqual([(await counts()).purchases,(await counts()).movements.length],[2,3]);

    const landedFreight={amount:30,carrier:'Transportista ficticio',reference:'F-001'};
    const freightBody={...body('QA-05',true),landedFreight};
    assert.equal((await confirm(freightBody)).status,403);
    assert.equal((await confirm(freightBody,'cashier','footwear')).status,403);
    const freightResult=await confirm(freightBody,'owner','footwear');
    assert.equal(freightResult.status,201,JSON.stringify(await freightResult.json()));
    const posted=(await exec("SELECT grand_total::text,document,lines,accounting_entry_id FROM purchase_invoices WHERE invoice_number='QA-05'")).rows[0];
    assert.equal(posted.grand_total,'50.0000');
    assert.deepEqual(posted.document.landedCost.allocated,[25.2,4.8]);
    assert.equal(posted.document.landedCost.amount,30);
    assert.deepEqual(posted.lines.map((line:any)=>line.unitCostUsd),[5.6,3.2]);
    const journal=(await exec("SELECT total_debe::text,total_haber::text,total_compras::text,lineas FROM accounting_entries WHERE id=$1",[posted.accounting_entry_id])).rows[0];
    assert.deepEqual([Number(journal.total_debe),Number(journal.total_haber),Number(journal.total_compras)],[80,80,50]);
    assert.deepEqual(journal.lineas.map((line:any)=>[line.cuenta,line.debe,line.haber]),[['Inventario de Mercancía',80,0],['Proveedores',0,50],['Cuentas por Pagar',0,30]]);
    const end=await counts();
    assert.deepEqual(end.stocks,[{id:'milk',stock:'36.0000',costo:'4.2000'},{id:'sugar',stock:'15.0000',costo:'2.3200'}]);
    assert.equal((await confirm({...body('QA-06',true),landedFreight},'owner','footwear')).status,409);
    assert.deepEqual(await counts(),end);
    assert.equal((await confirm({...freightBody,landedFreight:{...landedFreight,amount:-30}},'owner','footwear')).status,400);
    assert.deepEqual(await counts(),end);
  } finally{
    await stop?.();await pool?.end();await admin.query(`DROP DATABASE IF EXISTS ${name}`);await admin.end();
  }
});

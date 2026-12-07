import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { BATCH_SCHEMA, RECIPE_SCHEMA, APPLY_BATCH } from '../production/multiPresentationSql.ts';
import { APPLY_INVOICE_LOTS, LOT_INVOICE_SCHEMA, OPEN_INVOICE_LOT, VOID_INVOICE_LOTS } from './lotInvoiceSql.ts';

const one = '812c5f9a-e840-4dc6-a884-67b51a0ddc91';
const two = '812c5f9a-e840-4dc6-a884-67b51a0ddc92';
const elsewhere = '812c5f9a-e840-4dc6-a884-67b51a0ddc93';
const recipe = '812c5f9a-e840-4dc6-a884-67b51a0ddc99';
const entry = process.env.PGLITE_ENTRY;

test('isolated PostgreSQL: physical opening, multi-lot sale and void, rollback and tenancy', {skip:!entry}, async ()=>{
  const {PGlite}=await import(pathToFileURL(entry!).href);
  const db=new PGlite();
  try {
    await db.exec(`CREATE TABLE shoe_products(id text primary key,stock numeric NOT NULL,updated_at timestamptz);
      CREATE TABLE sales_transactions(id text primary key,items jsonb NOT NULL,numero_factura text,estado text NOT NULL DEFAULT 'completada',
      motivo_anulacion text,anulada_at timestamptz);
      INSERT INTO shoe_products VALUES('Y150',3,NULL),('Y1K',1,NULL);`);
    await db.exec(RECIPE_SCHEMA); await db.exec(BATCH_SCHEMA); await db.exec(LOT_INVOICE_SCHEMA);
    await db.exec(APPLY_BATCH); await db.exec(OPEN_INVOICE_LOT); await db.exec(APPLY_INVOICE_LOTS); await db.exec(VOID_INVOICE_LOTS);
    await db.query("INSERT INTO production_multi_recipes(company_id,id,name,data) VALUES ('F',$1,'Ficha','{}'),('B',$1,'Ficha','{}')",[recipe]);
    const batch = async (tenant:string,id:string,code:string,count:number,expiry:string) =>
      db.query(`INSERT INTO production_multi_batches(company_id,id,recipe_id,batch_code,
        produced_on,expires_on,request,data,created_by,released_at)
        VALUES($1,$2,$3,$4,'2026-12-01',$5,'{}',$6,'fixture','2026-12-01')`,[tenant,id,recipe,code,expiry,JSON.stringify({outputs:[{id:'Y150',quantity:count}]})]);
    await batch('F',one,'MP-FIRST',3,'2027-01-01');
    await batch('F',two,'MP-SECOND',5,'2027-01-02');
    await batch('B',elsewhere,'MP-OTHER',25,'2027-01-01');
    await assert.rejects(db.query("SELECT nexoss_open_invoice_lot('F',$1,'Y150',2,'2026-12-07')",[one]),/conciliación/);
    await db.query("SELECT nexoss_open_invoice_lot('F',$1,'Y150',3,'2026-12-07')",[one]);
    await db.query("INSERT INTO sale_lot_inventory VALUES ('F',$1,'Y150',5,5),('B',$2,'Y150',25,25)",[two,elsewhere]);
    await db.exec("UPDATE shoe_products SET stock=8 WHERE id='Y150'");
    const lote=(lotId:string,units:number)=>({lotId,units});
    const save = async (id:string, qty:number, lotSelection: unknown[]) => db.transaction(async (tx:any) => {
      await tx.query("INSERT INTO sales_transactions(id,items,numero_factura) VALUES($1,$2,$1)",[id,JSON.stringify([
        {producto_id:'Y150',cantidad:qty,lotSelection,confirmedLots:[{batchCode:'fake',units:qty}]},
      ])]);
      return tx.query("SELECT nexoss_apply_invoice_lots('F',$1,'2026-12-07') AS items",[id]);
    });
    const bal=async()=> (await db.query("SELECT id,stock::integer FROM shoe_products ORDER BY id")).rows;
    assert.deepEqual(await bal(),[{id:'Y150',stock:8},{id:'Y1K',stock:1}]);
    await assert.rejects(save('cross',3,[lote(one,1),lote(elsewhere,2)]),/ya no está disponible/);
    await assert.rejects(save('too-few',2,[lote(one,1)]),/cada unidad/);
    assert.deepEqual(await bal(),[{id:'Y150',stock:8},{id:'Y1K',stock:1}]);
    assert.deepEqual((await db.query("SELECT count(*)::integer AS sales FROM sales_transactions")).rows,[{sales:0}]);
    const sale=await save('good',4,[lote(one,3),lote(two,1)]);
    assert.deepEqual(sale.rows[0].items[0].confirmedLots,[
      {lotId:one,batchCode:'MP-FIRST',units:3},{lotId:two,batchCode:'MP-SECOND',units:1},
    ]);
    assert.ok(!('lotSelection' in sale.rows[0].items[0]));
    assert.deepEqual(await bal(),[{id:'Y150',stock:4},{id:'Y1K',stock:1}]);
    await assert.rejects(save('good',4,[lote(one,3),lote(two,1)]),/duplicate key/);
    await assert.rejects(save('later',2,[lote(one,2)]),/ya no está disponible/);
    await db.query("SELECT nexoss_void_invoice_lots('F','good','fixture')");
    await db.query("SELECT nexoss_void_invoice_lots('F','good','retry')");
    assert.deepEqual(await bal(),[{id:'Y150',stock:8},{id:'Y1K',stock:1}]);
    assert.deepEqual((await db.query("SELECT available_units FROM sale_lot_inventory ORDER BY company_id,batch_id")).rows,[
      {available_units:25},{available_units:3},{available_units:5},
    ]);
  } finally {await db.close();}
});

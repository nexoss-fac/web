import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {ADD_FITGURT_CASH,APPLY_VAT_RETENTION,FITGURT_RECEIVABLE_SQL,VAT_RETENTION_SCHEMA,VAT_RETENTION_VOID_GUARD,VAT_RETENTION_VOID_TRIGGER} from './vatRetentionSql.ts';

const testEntry=process.env.PGLITE_ENTRY;
test('PostgreSQL: retención reduce saldo sin ingresar caja; protege identidad, monto y reintentos', {skip:!testEntry},async()=>{
  const {PGlite}=await import(pathToFileURL(testEntry!).href);
  const db=new PGlite();
  try {
    await db.exec(`CREATE TABLE sales_transactions(id text primary key, numero_factura text, cliente_rif text,
      estado text, aplica_iva bool, iva_monto_usd numeric, tasa_cambio numeric, total_usd numeric, total_bs numeric, fecha timestamptz, pagos jsonb);
      CREATE TABLE nexoss_collection_payments(id text primary key,sale_id text,amount_usd numeric,amount_bs numeric,exchange_rate numeric,method text,reference text,recorded_by_uid text);
      CREATE TABLE nexoss_dispatch_followups(sale_id text primary key,status text,updated_at timestamptz);
      INSERT INTO sales_transactions VALUES ('venta','F-100','J-12345678-9','completada',true,16,40,116,4640,'2026-11-01T12:00:00Z','[]'),
       ('exenta','F-101','J123456789','completada',false,0,40,100,4000,'2026-11-01T12:00:00Z','[]');
      INSERT INTO nexoss_dispatch_followups VALUES ('venta','open',NULL);`);
    for (const stmt of [VAT_RETENTION_SCHEMA,FITGURT_RECEIVABLE_SQL,APPLY_VAT_RETENTION,ADD_FITGURT_CASH,VAT_RETENTION_VOID_GUARD,VAT_RETENTION_VOID_TRIGGER]) await db.exec(stmt);
    const id='fab0f56d-7f6c-41d7-ab8e-b55bbac4d752';
    const pdf=Buffer.from('%PDF-fixture').toString('base64');
    const apply=(over:Record<string,string|number>={})=>{
      const d={invoice:'F-100',rif:'J123456789',certificate:'CR-001',amount:480,total:4640,hash:'hash-fixture',...over};
      return db.query(`SELECT nexoss_receive_vat_retention($1,$2,$3,$4,'2026-11-02',$5,$6,$7,$8,'actor') AS result`,
        [id,d.invoice,d.rif,d.certificate,d.amount,d.total,pdf,d.hash]);
    };
    await assert.rejects(apply({rif:'J000000000'}),/identifican una sola/);
    await assert.rejects(apply({invoice:'F-101'}),/IVA discriminado/);
    await assert.rejects(apply({total:4639.70}),/no coincide/);
    await assert.rejects(apply({amount:700}),/supera el IVA/);
    const first=(await apply({invoice:'00100'})).rows[0].result;
    assert.deepEqual(first,{id,invoice:'F-100',amountUsd:12,remaining:104,duplicate:false});
    assert.equal((await apply()).rows[0].result.duplicate,true);
    await assert.rejects(apply({amount:440}),/datos distintos/);
    await assert.rejects(apply({certificate:'CR-002',hash:'other',amount:200}),/supera el IVA/);
    assert.deepEqual((await db.query("SELECT count(*)::integer AS n FROM nexoss_collection_payments")).rows,[{n:0}]);
    await assert.rejects(db.exec("UPDATE sales_transactions SET estado='anulada' WHERE id='venta'"),/retención vinculada/);
    await assert.rejects(db.query("SELECT nexoss_add_collection_cash('cash','venta',105,4200,40,'Banco','','actor')"),/supera el saldo/);
    assert.deepEqual((await db.query("SELECT nexoss_add_collection_cash('cash','venta',104,4160,40,'Banco','','actor')::integer AS balance")).rows,[{balance:0}]);
    assert.deepEqual((await db.query("SELECT status FROM nexoss_dispatch_followups")).rows,[{status:'paid'}]);
    const original=await db.query("SELECT encode(pdf,'base64') AS pdf FROM nexoss_vat_retentions_received");
    assert.deepEqual(original.rows,[{pdf}]);
    assert.equal((await apply()).rows[0].result.remaining,0);
  } finally {await db.close();}
});

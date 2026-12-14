import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {VAT_RETENTION_INSTALL_STATEMENTS} from './vatRetentionSql.ts';
import {COLLECTION_PAYMENT_RECEIPT_SCHEMA,CONCILIATE_COLLECTION_PAYMENT} from './paymentReceiptSql.ts';

const pglite=process.env.PGLITE_ENTRY;
test('abono y recibo se registran juntos a su fecha y tasa, sin duplicar ni reemplazar IVA',{skip:!pglite},async()=>{
  const {PGlite}=await import(pathToFileURL(pglite!).href);
  const db=new PGlite({now:()=>new Date('2026-12-07T13:00:00Z')});
  try {
    await db.exec(`CREATE TABLE sales_transactions(id text primary key, numero_factura text, cliente_rif text,
      estado text, aplica_iva bool, iva_monto_usd numeric, tasa_cambio numeric, total_usd numeric, total_bs numeric, fecha timestamptz, pagos jsonb);
      CREATE TABLE nexoss_collection_payments(id text primary key,sale_id text,amount_usd numeric,amount_bs numeric,exchange_rate numeric,method text,reference text,recorded_by_uid text,paid_at timestamptz DEFAULT now());
      CREATE TABLE nexoss_dispatch_followups(sale_id text primary key,status text,updated_at timestamptz);
      INSERT INTO sales_transactions VALUES ('s1','F-101','J123456789','completada',true,16,40,116,4640,'2026-11-01T12:00:00Z','[]'),
         ('s2','F-102','J222222222','completada',true,16,40,116,4640,'2026-11-01T12:00:00Z','[]');
      INSERT INTO nexoss_dispatch_followups VALUES ('s1','open',NULL),('s2','open',NULL);`);
    for(const stmt of [...VAT_RETENTION_INSTALL_STATEMENTS,COLLECTION_PAYMENT_RECEIPT_SCHEMA,CONCILIATE_COLLECTION_PAYMENT])await db.query(stmt);
    const file=Buffer.from('%PDF-ficticio').toString('base64');
    const apply=(options:Record<string,string|number>={})=>{
      const d={sale:'s1',id:'abono-1',bs:2100,rate:42,day:'2026-11-05',ref:'PAGO001',mime:'application/pdf',hash:'H1',...options};
      return db.query(`SELECT nexoss_conciliate_collection_payment($1,$2,$3,$4,$5,'Transferencia',$6,'actor',
       'recibo.pdf',$7,$8,$9,'manual') AS result`,[d.id,d.sale,d.bs,d.rate,d.day,d.ref,d.mime,file,d.hash]);
    };
    await assert.rejects(apply({day:'2026-10-30'}),/anterior/);
    await assert.rejects(apply({day:'2099-12-07'}),/posterior/);
    // Failing late (private file constraint) must roll the entire payment back.
    await assert.rejects(apply({mime:'text/html'}),/check constraint/);
    assert.deepEqual((await db.query('SELECT count(*)::int AS n FROM nexoss_collection_payments')).rows,[{n:0}]);
    const payment=(await apply()).rows[0].result;
    assert.deepEqual(payment,{id:'abono-1',remaining:66,amountUsd:50,duplicate:false});
    assert.equal((await apply({id:'intento-2'})).rows[0].result.duplicate,true);
    await assert.rejects(apply({id:'intento-3',sale:'s2'}),/otra factura/);
    await assert.rejects(apply({id:'intento-4',hash:'H2'}),/referencia/);
    await assert.rejects(apply({id:'intento-5',hash:'H2',ref:'PAGO002',bs:3000}),/supera el saldo/);
    assert.deepEqual((await db.query(`SELECT amount_usd::int AS amount,exchange_rate::int AS rate,
      (paid_at AT TIME ZONE 'America/Caracas')::date::text AS day
      FROM nexoss_collection_payments`)).rows,[{amount:50,rate:42,day:'2026-11-05'}]);
    assert.deepEqual((await db.query("SELECT encode(original,'base64') AS content FROM nexoss_collection_payment_receipts")).rows,[{content:file}]);
    assert.deepEqual((await db.query("SELECT count(*)::int AS n FROM nexoss_vat_retentions_received")).rows,[{n:0}]);
  }finally{await db.close();}
});

test('corrige únicamente el importe del recibo, audita y no duplica el efectivo',{skip:!pglite},async()=>{
  const {PGlite}=await import(pathToFileURL(pglite!).href);
  const {COLLECTION_RECEIPT_CORRECTION_SCHEMA,CORRECT_COLLECTION_RECEIPT}=await import('./paymentReceiptCorrectionSql.ts');
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE sales_transactions(id text primary key, numero_factura text, cliente_rif text,
      estado text, aplica_iva bool, iva_monto_usd numeric, tasa_cambio numeric, total_usd numeric, total_bs numeric, fecha timestamptz, pagos jsonb);
      CREATE TABLE nexoss_collection_payments(id text primary key,sale_id text,amount_usd numeric,amount_bs numeric,exchange_rate numeric,method text,reference text,recorded_by_uid text,paid_at timestamptz DEFAULT now());
      CREATE TABLE nexoss_dispatch_followups(sale_id text primary key,status text,updated_at timestamptz);
      INSERT INTO sales_transactions VALUES ('s1','F-101','J123456789','completada',true,11.20,900,81.20,73080,'2026-11-25T12:00:00Z','[]'),
        ('s2','F-102','J222222222','completada',true,11.20,900,81.20,73080,'2026-11-25T12:00:00Z','[]');
      INSERT INTO nexoss_dispatch_followups VALUES ('s1','open',NULL),('s2','open',NULL);`);
    for(const stmt of [...VAT_RETENTION_INSTALL_STATEMENTS,COLLECTION_PAYMENT_RECEIPT_SCHEMA,CONCILIATE_COLLECTION_PAYMENT,
       COLLECTION_RECEIPT_CORRECTION_SCHEMA,CORRECT_COLLECTION_RECEIPT])await db.query(stmt);
    const file=Buffer.from('%PDF-recibo-ficticio').toString('base64');
    await db.query("SELECT nexoss_receive_vat_retention($1,'F-101','J123456789','CERT-01','2026-11-26',10080,73080,$2,'test-vat','actor')",
       ['11111111-2222-4333-8444-555555555555',file]);
    await db.query(`SELECT nexoss_conciliate_collection_payment('abono-1','s1',64579.46,935.4819,'2026-12-04','Transferencia',
      '00156686','actor','recibo.pdf','application/pdf',$1,'test-file','recorded')`,[file]);
    const uuid='99999999-2222-4333-8444-555555555555',uuid2='22222222-2222-4333-8444-555555555555';
    const apply=(id=uuid,sale='s1',original='64579.46',total='65483.86')=>db.query(
       "SELECT nexoss_correct_collection_receipt($1,$2,'abono-1',$3,$4,'Incluye diferencia del mismo depósito','actor') AS result",[id,sale,original,total]);
    await assert.rejects(apply(uuid,'s2'),/abono original/);
    await assert.rejects(apply(uuid,'s1','64579.46','65499.00'),/supera el saldo/);
    assert.deepEqual((await apply()).rows[0].result,{remaining:0,amountUsd:70,duplicate:false});
    assert.equal((await apply()).rows[0].result.duplicate,true);
    await assert.rejects(apply(uuid2),/monto original cambió/);
    assert.deepEqual((await db.query("SELECT status FROM nexoss_dispatch_followups WHERE sale_id='s1'")).rows,[{status:'paid'}]);
    assert.deepEqual((await db.query(`SELECT p.amount_usd::text AS usd,p.amount_bs::text AS bs,p.exchange_rate::text AS rate,p.reference,
      r.payment_day::text as day,encode(r.original,'base64') AS proof
      FROM nexoss_collection_payments p JOIN nexoss_collection_payment_receipts r ON r.payment_id=p.id`)).rows,
       [{usd:'70.00',bs:'65483.86',rate:'935.4819',reference:'00156686',day:'2026-12-04',proof:file}]);
    assert.deepEqual((await db.query('SELECT old_bs::text,new_bs::text,old_usd::text,new_usd::text FROM nexoss_collection_receipt_corrections')).rows,
      [{old_bs:'64579.46',new_bs:'65483.86',old_usd:'69.03',new_usd:'70.00'}]);
    assert.equal((await db.query('SELECT amount_usd::text AS iva FROM nexoss_vat_retentions_received')).rows[0].iva,'11.20');
    assert.equal((await apply(uuid2,'s1','65483.86','64579.46')).rows[0].result.remaining,0.97);
    assert.equal((await db.query("SELECT status FROM nexoss_dispatch_followups WHERE sale_id='s1'")).rows[0].status,'partial');
  }finally{await db.close();}
});

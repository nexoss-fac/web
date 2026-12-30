import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import { BINANCE_PAY_CLAIMS_SCHEMA, BINANCE_PAY_CLAIM_INSERT, BINANCE_PAY_EXCLUSIONS_SCHEMA, BINANCE_PAY_READ_AVAILABILITY } from './binancePayClaim.ts';
import { INVOICE_CHECKOUT_FUNCTION } from '../sales/invoiceCheckout.ts';
import { MN_RECTIFICATION_SCHEMA } from '../sales/invoiceRectification.ts';

const FIXTURE_SQL = `
CREATE TABLE invoice_sequences (id text PRIMARY KEY, last_number integer NOT NULL, checkout_id text, checkout_invoice text, updated_at timestamptz);
CREATE TABLE invoice_checkout_cancelled (id text PRIMARY KEY);
CREATE TABLE sales_transactions (id varchar(64) PRIMARY KEY, numero_factura text UNIQUE, estado text DEFAULT 'completada');
CREATE TABLE shoe_products(id text PRIMARY KEY,stock integer);
INSERT INTO shoe_products VALUES ('test-product',2);
`;
const values = (id: string, sale: string, company=MAKD_CREDIT_COMPANY_ID) =>
  [id,company,sale,'c'.repeat(64),'2200','2026-12-23T21:59:00Z','2026-12-22T00:00:00.000Z','fixture-policy','0.99','2178'];
const issue = "INSERT INTO sales_transactions(id,numero_factura) VALUES ($1::text,(SELECT invoice FROM nexoss_invoice_checkout('MK',$1::text,'issue-direct',NULL))) RETURNING numero_factura";
const decrement = "UPDATE shoe_products SET stock=stock-1 WHERE id='test-product'";

// Runs locally with optional PGlite (same PostgreSQL engine, no network).
test('isolated PostgreSQL engine: duplicate claim and failed sale rollback; void does not free claim',
  {skip: !process.env.PGLITE_ENTRY},async()=>{
  const {PGlite}=await import(pathToFileURL(process.env.PGLITE_ENTRY!).href);
  const db=new PGlite();
  try{
    for(const sql of [FIXTURE_SQL,MN_RECTIFICATION_SCHEMA,INVOICE_CHECKOUT_FUNCTION,BINANCE_PAY_CLAIMS_SCHEMA]) await db.exec(sql);
    const sale1=randomUUID(),sale2=randomUUID();
    // Missing historical registry cannot be interpreted as a free payment.
    await assert.rejects(db.query(BINANCE_PAY_READ_AVAILABILITY,[MAKD_CREDIT_COMPANY_ID,'PAY_A']));
    await db.exec(BINANCE_PAY_EXCLUSIONS_SCHEMA);
    await db.query('INSERT INTO nexoss_binance_pay_exclusions(transaction_id,company_id,source_type,review_reference) VALUES ($1,$2,$3,$4)',
      ['OLD_FIXTURE',MAKD_CREDIT_COMPANY_ID,'historical_sale','audit-fixture']);
    const read=async(id:string,company:string=MAKD_CREDIT_COMPANY_ID)=>(await db.query(BINANCE_PAY_READ_AVAILABILITY,[company,id])).rows[0].availability;
    assert.equal(await read('OLD_FIXTURE'),'excluded');
    assert.equal(await read('PAY_A'),'available');
    assert.equal(await read('PAY_A','00000000-0000-4000-8000-000000000001'),'unknown');
    assert.equal(await read(''),'unknown');
    assert.equal((await db.query(BINANCE_PAY_READ_AVAILABILITY,[null,'PAY_A'])).rows[0].availability,'unknown');
    // Claim before invoice allocation, in same transaction.
    const emit=(txid:string,saleId:string,company:string=MAKD_CREDIT_COMPANY_ID,fail=false)=>db.transaction(async(tx:any)=>{
      await tx.query(BINANCE_PAY_CLAIM_INSERT,values(txid,saleId,company));
      const row=(await tx.query(issue,[saleId])).rows[0];
      await tx.query(decrement);
      if(fail) await tx.query('SELECT 1/0');
      return row;
    });
    await assert.rejects(emit('PAY_A',sale1,'00000000-0000-4000-8000-000000000001'));
    await assert.rejects(emit('PAY_A',sale1,MAKD_CREDIT_COMPANY_ID,true));
    assert.equal((await db.query("SELECT stock FROM shoe_products")).rows[0].stock,2);
    assert.equal((await db.query("SELECT * FROM nexoss_binance_pay_claims")).rows.length,0);
    assert.equal((await emit('PAY_A',sale1)).numero_factura,'MK-000001');
    assert.equal(await read('PAY_A'),'claimed');
    const wrongValuation=values('WRONG_VALUATION',sale1);wrongValuation[9]='2200';
    await assert.rejects(db.query(BINANCE_PAY_CLAIM_INSERT,wrongValuation),{code:'23514'});
    const beforeCutoff=values('BEFORE_CUTOVER',sale1);beforeCutoff[5]=beforeCutoff[6];
    await assert.rejects(db.query(BINANCE_PAY_CLAIM_INSERT,beforeCutoff),{code:'23514'});
    await assert.rejects(emit('PAY_A',sale2));
    await db.query("UPDATE sales_transactions SET estado='anulada' WHERE id=$1",[sale1]);
    await assert.rejects(emit('PAY_A',sale2));
    await assert.rejects(db.query("DELETE FROM sales_transactions WHERE id=$1",[sale1]));
    assert.equal((await db.query("SELECT stock FROM shoe_products")).rows[0].stock,1);
    assert.equal((await emit('PAY_B',sale2)).numero_factura,'MK-000002');
    assert.equal((await db.query("SELECT * FROM nexoss_binance_pay_claims")).rows.length,2);
    assert.equal((await db.query("SELECT stock FROM shoe_products")).rows[0].stock,0);
  }finally{await db.close();}
});

// Real PostgreSQL CI only: same payment submitted by two cashiers concurrently.
test('PostgreSQL CI: only one concurrent claimant can emit; duplicate cannot consume number or stock',
  {skip: !process.env.CONTROL_PLANE_TEST_DATABASE_URL},async()=>{
  const pool=new Pool({connectionString:process.env.CONTROL_PLANE_TEST_DATABASE_URL,max:3,connectionTimeoutMillis:5000});
  const schema='binance_pay_test_'+randomUUID().replaceAll('-','');
  const tx=async<T>(fn:(c:PoolClient)=>Promise<T>)=>{
    const c=await pool.connect();
    try{await c.query('BEGIN');await c.query('SET LOCAL search_path = '+schema+',pg_catalog');
      const result=await fn(c);await c.query('COMMIT');return result;
    }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
  }
  try{
    await pool.query('CREATE SCHEMA '+schema);
    await tx(async c=>{for(const sql of [FIXTURE_SQL,MN_RECTIFICATION_SCHEMA,INVOICE_CHECKOUT_FUNCTION,BINANCE_PAY_CLAIMS_SCHEMA])await c.query(sql);});
    const emit=(pay:string,sale:string)=>tx(async c=>{
      await c.query(BINANCE_PAY_CLAIM_INSERT,values(pay,sale));
      const row=(await c.query(issue,[sale])).rows[0];
      await c.query(decrement);return row.numero_factura;
    });
    const attempts=await Promise.allSettled([emit('SAME_PAY',randomUUID()),emit('SAME_PAY',randomUUID())]);
    assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);
    assert.equal(attempts.filter(a=>a.status==='rejected' && a.reason.code==='23505').length,1);
    assert.equal(await tx(async c=>(await c.query('SELECT stock FROM shoe_products')).rows[0].stock),1);
    assert.equal(await emit('DISTINCT_PAY',randomUUID()),'MK-000002');
    assert.equal(await tx(async c=>(await c.query('SELECT count(*)::int AS n FROM nexoss_binance_pay_claims')).rows[0].n),2);
  }finally{await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await pool.end();}
});

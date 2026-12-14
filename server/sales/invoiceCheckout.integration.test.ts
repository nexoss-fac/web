import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { INVOICE_CHECKOUT_FUNCTION } from './invoiceCheckout.ts';

const connectionString = process.env.CONTROL_PLANE_TEST_DATABASE_URL?.trim();

test('la vista previa y la recarga no reservan ni consumen el siguiente correlativo', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 });
  const client = await pool.connect();
  const schema = 'invoice_test_' + randomUUID().replaceAll('-', '');
  try {
    await client.query('BEGIN');
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET LOCAL search_path = ${schema}, pg_catalog`);
    await client.query(`
      CREATE TABLE invoice_sequences (id text PRIMARY KEY, last_number integer NOT NULL, checkout_id text, checkout_invoice text, updated_at timestamptz);
      CREATE TABLE invoice_checkout_cancelled (id text PRIMARY KEY);
      CREATE TABLE sales_transactions (id text PRIMARY KEY, numero_factura text UNIQUE);
    `);
    await client.query(INVOICE_CHECKOUT_FUNCTION);
    const cajaA = randomUUID(), cajaB = randomUUID();
    const next = async (prefix: 'MN' | 'MK', action: string, draft: string | null = null, invoice: string | null = null) =>
      (await client.query('SELECT * FROM nexoss_invoice_checkout($1,$2,$3,$4)', [prefix, draft, action, invoice])).rows[0];
    assert.equal((await next('MN','preview')).invoice,'MN-000101');
    assert.equal((await next('MK','status',cajaA)).status,'empty');
    assert.equal((await client.query('SELECT * FROM invoice_sequences')).rowCount,0);
    await client.query("INSERT INTO sales_transactions VALUES ('existing','MK-000127')");
    assert.equal((await next('MK','preview')).invoice,'MK-000128');
    const held = await next('MK','hold',cajaA);
    assert.equal(held.invoice,'MK-000128');
    assert.equal((await next('MK','hold',cajaB)).status,'busy');
    assert.equal((await next('MK','status',cajaB)).status,'empty');
    assert.equal((await next('MK','status',cajaA)).invoice,'MK-000128');
    assert.equal((await next('MK','preview')).invoice,'MK-000128');
    await client.query('SAVEPOINT checkout_attempt');
    await next('MK','issue',cajaA,held.invoice);
    await client.query('ROLLBACK TO SAVEPOINT checkout_attempt');
    assert.equal((await next('MK','status',cajaA)).status,'held');
    assert.equal((await next('MK','preview')).invoice,'MK-000128');
    await next('MK','issue',cajaA,held.invoice);
    await client.query('INSERT INTO sales_transactions VALUES ($1,$2)',[cajaA,held.invoice]);
    assert.equal((await next('MK','status',cajaA)).status,'issued');
    assert.equal((await next('MK','preview')).invoice,'MK-000129');
    assert.equal((await next('MK','hold',cajaB)).invoice,'MK-000129');
    await next('MK','release',cajaB);
    assert.equal((await next('MK','status',cajaB)).status,'cancelled');
    assert.equal((await next('MK','preview')).invoice,'MK-000129');
    assert.equal((await next('MN','preview')).invoice,'MN-000101'); // MK and MN use separate series.
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
    await pool.end();
  }
});

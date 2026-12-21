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

    await client.query("INSERT INTO sales_transactions VALUES ('historical-mn','MN-000114')");
    await client.query("INSERT INTO invoice_sequences (id,last_number) VALUES ('MN',147)");
    const newMnDraft = randomUUID();
    const emitMn = () => client.query(
      "INSERT INTO sales_transactions VALUES ($1,(SELECT invoice FROM nexoss_invoice_checkout('MN',$1,'issue-direct',NULL))) RETURNING numero_factura",
      [newMnDraft],
    );
    await client.query('SAVEPOINT mn_drift');
    await assert.rejects(emitMn(), { code: 'P0103' });
    await client.query('ROLLBACK TO SAVEPOINT mn_drift');
    assert.equal((await client.query("SELECT last_number FROM invoice_sequences WHERE id='MN'")).rows[0].last_number,147);
    assert.equal((await client.query("SELECT count(*)::int AS count FROM sales_transactions WHERE numero_factura='MN-000148'")).rows[0].count,0);
    // Simulate a reconciled counter in this disposable fixture, never in production.
    await client.query("UPDATE invoice_sequences SET last_number=114,checkout_id=$1,checkout_invoice='MN-000148' WHERE id='MN'", [newMnDraft]);
    await client.query('SAVEPOINT mn_legacy_hold');
    await assert.rejects(emitMn(), { code: 'P0103' });
    await client.query('ROLLBACK TO SAVEPOINT mn_legacy_hold');
    await client.query("UPDATE invoice_sequences SET checkout_id=NULL,checkout_invoice=NULL WHERE id='MN'");
    assert.equal((await next('MN','preview')).invoice,'MN-000115');
    assert.equal((await next('MN','preview')).invoice,'MN-000115');
    assert.equal((await client.query("SELECT last_number FROM invoice_sequences WHERE id='MN'")).rows[0].last_number,114);
    await client.query('SAVEPOINT mn_issue');
    assert.equal((await emitMn()).rows[0].numero_factura,'MN-000115');
    await client.query('ROLLBACK TO SAVEPOINT mn_issue');
    assert.equal((await next('MN','preview')).invoice,'MN-000115');
    assert.equal((await emitMn()).rows[0].numero_factura,'MN-000115');
    assert.equal((await next('MN','preview')).invoice,'MN-000116');
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
    await pool.end();
  }
});

test('emisión directa serializa dos cajas, revierte fallos y aísla empresas', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 5000 });
  const a = 'invoice_a_' + randomUUID().replaceAll('-', '');
  const b = 'invoice_b_' + randomUUID().replaceAll('-', '');
  const run = async (schema: string, exec: (c: import('pg').PoolClient) => Promise<any>) => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL search_path = ${schema}, pg_catalog`);
      const result = await exec(c);
      await c.query('COMMIT');
      return result;
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally { c.release(); }
  };
  const issue = (c: import('pg').PoolClient, id: string, series = 'MK', reserved: string | null = null) => c.query(
    "INSERT INTO sales_transactions VALUES ($1,(SELECT invoice FROM nexoss_invoice_checkout($2,$1,'issue-direct',$3))) RETURNING numero_factura",
    [id, series, reserved],
  );
  try {
    for (const schema of [a, b]) {
      await pool.query(`CREATE SCHEMA ${schema}`);
      await run(schema, async c => {
        await c.query(`
          CREATE TABLE invoice_sequences (id text PRIMARY KEY, last_number integer NOT NULL, checkout_id text, checkout_invoice text, updated_at timestamptz);
          CREATE TABLE invoice_checkout_cancelled (id text PRIMARY KEY);
          CREATE TABLE sales_transactions (id text PRIMARY KEY, numero_factura text UNIQUE);
        `);
        await c.query(INVOICE_CHECKOUT_FUNCTION);
      });
    }
    const firstDraft = randomUUID(), secondDraft = randomUUID();
    const duo = await Promise.all([run(a, c => issue(c, firstDraft)), run(a, c => issue(c, secondDraft))]);
    assert.deepEqual(duo.map(r => r.rows[0].numero_factura).sort(), ['MK-000001', 'MK-000002']);
    await assert.rejects(run(a, c => issue(c, firstDraft)), { code: '23505' });
    await assert.rejects(run(a, async c => {
      assert.equal((await issue(c, randomUUID())).rows[0].numero_factura,'MK-000003');
      await c.query('SELECT 1/0');
    }), { code: '22012' });
    assert.equal((await run(a, c => issue(c, randomUUID()))).rows[0].numero_factura,'MK-000003');
    assert.equal((await run(b, c => issue(c, firstDraft))).rows[0].numero_factura,'MK-000001');
    assert.equal((await run(b, c => issue(c, randomUUID(), 'MN'))).rows[0].numero_factura,'MN-000101');

    const old = randomUUID();
    const held = await run(a, c => c.query("SELECT * FROM nexoss_invoice_checkout('MK',$1,'hold',NULL)", [old]));
    assert.equal(held.rows[0].invoice, 'MK-000004');
    await assert.rejects(run(a, c => issue(c, randomUUID())), { code: 'P0101' });
    const legacy = await run(a, c => issue(c, old, 'MK', held.rows[0].invoice));
    assert.equal(legacy.rows[0].numero_factura, 'MK-000004');
    assert.equal((await run(a, c => issue(c, randomUUID()))).rows[0].numero_factura,'MK-000005');
  } finally {
    for (const schema of [a, b]) await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
});

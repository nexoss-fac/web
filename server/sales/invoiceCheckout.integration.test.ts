import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { INVOICE_CHECKOUT_FUNCTION } from './invoiceCheckout.ts';
import { MN_RECTIFICATION_SCHEMA, MN_RECTIFICATION_FUNCTION } from './invoiceRectification.ts';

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
    await client.query(MN_RECTIFICATION_SCHEMA);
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
        await c.query(MN_RECTIFICATION_SCHEMA);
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

test('rectificación MN no impresa conserva la anulada, revierte en fallo y asigna una sola vez', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 });
  const client = await pool.connect();
  const schema = 'invoice_rect_' + randomUUID().replaceAll('-', '');
  try {
    await client.query('BEGIN');
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET LOCAL search_path = ${schema}, pg_catalog`);
    await client.query(`CREATE TABLE invoice_sequences(id text PRIMARY KEY, last_number int NOT NULL, checkout_id text, checkout_invoice text, updated_at timestamptz);
CREATE TABLE invoice_checkout_cancelled(id text PRIMARY KEY);
CREATE TABLE sales_transactions (
  id text PRIMARY KEY, numero_factura text UNIQUE, cliente_nombre text,cliente_apellido text,cliente_rif text,cliente_telefono text,
  cliente_correo text,cliente_direccion text,orden_entrega text,condicion_pago text,plazo_credito_dias smallint,
  subtotal_usd numeric,descuento_usd numeric,aplica_iva boolean,iva_incluido boolean,porcentaje_iva numeric,iva_monto_usd numeric,
  total_usd numeric,total_bs numeric,costo_total_usd numeric,ganancia_neta_usd numeric,tasa_cambio numeric,
  items jsonb,pagos jsonb,fecha timestamptz,usuario text,notas text,estado text,anulada_at timestamptz,
  total_positivo_inmediato_usd numeric,total_cashea_pendiente_usd numeric,estado_cashea text);
CREATE TABLE accounting_entries(origen_id text,documento text);
CREATE TABLE nexoss_collection_payments(sale_id text);
CREATE TABLE nexoss_collection_delivery_proofs(sale_id text);
CREATE TABLE nexoss_invoice_email_logs(sale_id text);
CREATE TABLE nexoss_dispatch_followups(sale_id text, invoice_number text);
CREATE TABLE nexoss_vat_retentions_received(sale_id text);
CREATE TABLE nexoss_customer_orders(invoice_sale_id text);
CREATE TABLE cashea_monthly_closes(invoice_number text);
CREATE TABLE shoe_products(id text PRIMARY KEY,stock numeric NOT NULL);
INSERT INTO invoice_sequences (id,last_number) VALUES ('MN',148);
INSERT INTO sales_transactions (id,numero_factura,estado) VALUES ('older','MN-000114','completada'),('cancelled','MN-000108','anulada');
INSERT INTO sales_transactions (id,numero_factura,cliente_nombre,condicion_pago,tasa_cambio,items,pagos,fecha,estado,anulada_at,total_usd,total_bs,estado_cashea)
VALUES ('original','MN-000148','Cliente de prueba','credito',947.40,'[{"producto_id":"a","cantidad":93},{"producto_id":"b","cantidad":12}]','[]',NOW(),'anulada',NOW(),219.76,208203.13,'sin_cashea');
UPDATE sales_transactions SET plazo_credito_dias=7 WHERE id='original';
INSERT INTO shoe_products VALUES ('a',93),('b',11);`);
    await client.query(MN_RECTIFICATION_SCHEMA);
    await client.query(MN_RECTIFICATION_FUNCTION);
    await client.query(INVOICE_CHECKOUT_FUNCTION);
    const rectify = (invoice = 'MN-000115') => client.query(
      "SELECT * FROM nexoss_rectify_unprinted_mn('original',$1,'owner','Error interno sin emisión en papel',947.40)",[invoice]);
    const preview = async () => (await client.query("SELECT invoice FROM nexoss_invoice_checkout('MN',NULL,'preview')")).rows[0].invoice;
    assert.equal(await preview(),'MN-000149');
    await client.query('SAVEPOINT insufficient_inventory');
    await assert.rejects(rectify(), { code:'P0110' });
    await client.query('ROLLBACK TO SAVEPOINT insufficient_inventory');
    assert.equal((await client.query("SELECT stock FROM shoe_products WHERE id='a'")).rows[0].stock,'93');
    assert.equal(await preview(),'MN-000149');
    await client.query("UPDATE shoe_products SET stock=45 WHERE id='b'");
    await client.query("INSERT INTO nexoss_invoice_email_logs VALUES ('original')");
    await client.query('SAVEPOINT already_emailed');
    await assert.rejects(rectify(), { code:'P0110' });
    await client.query('ROLLBACK TO SAVEPOINT already_emailed');
    await client.query("DELETE FROM nexoss_invoice_email_logs WHERE sale_id='original'");
    await client.query('SAVEPOINT invalid_number');
    await assert.rejects(rectify('MN-000116'), { code:'P0110' });
    await client.query('ROLLBACK TO SAVEPOINT invalid_number');
    assert.deepEqual((await rectify()).rows[0],{invoice:'MN-000115',already_saved:false});
    assert.deepEqual((await rectify()).rows[0],{invoice:'MN-000115',already_saved:true});
    assert.equal(await preview(),'MN-000116');
    assert.deepEqual((await client.query("SELECT id,stock FROM shoe_products ORDER BY id")).rows,[{id:'a',stock:'0'},{id:'b',stock:'33'}]);
    assert.deepEqual((await client.query("SELECT numero_factura,estado FROM sales_transactions ORDER BY numero_factura")).rows,[
      {numero_factura:'MN-000108',estado:'anulada'},{numero_factura:'MN-000114',estado:'completada'},
      {numero_factura:'MN-000115',estado:'completada'},{numero_factura:'MN-000148',estado:'anulada'},
    ]);
    assert.equal((await client.query("SELECT plazo_credito_dias FROM sales_transactions WHERE numero_factura='MN-000115'")).rows[0].plazo_credito_dias,7);
    const issued = await client.query("INSERT INTO sales_transactions(id,numero_factura) VALUES($1,(SELECT invoice FROM nexoss_invoice_checkout('MN',$1,'issue-direct',NULL))) RETURNING numero_factura", [randomUUID()]);
    assert.equal(issued.rows[0].numero_factura,'MN-000116');
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
    await pool.end();
  }
});

test('rectificación de cobro POS conserva factura y stock, y bloquea duplicados y cierres', {skip:!connectionString}, async () => {
  const { CASH_TO_POS_AUDIT_SCHEMA, CASH_TO_POS_CORRECTION } = await import('./cashToPosCorrection.ts');
  const parsed = new URL(connectionString!);
  assert.ok(['127.0.0.1','localhost'].includes(parsed.hostname) && parsed.pathname === '/nexoss_test');
  const pool = new Pool({connectionString,max:1,connectionTimeoutMillis:5000});
  const client = await pool.connect();
  const schema = 'cash_to_pos_' + randomUUID().replaceAll('-','');
  const payment = {id:'p1',cuenta:'Efectivo USD',moneda:'USD',monto:10,tasa:1,estado_liquidacion:'liquidado_inmediato',monto_equivalente_usd:10};
  try {
    await client.query('BEGIN');
    await client.query('CREATE SCHEMA '+schema);
    await client.query('SET LOCAL search_path='+schema+',pg_catalog');
    await client.query(`
      CREATE TABLE sales_transactions(id varchar(64) primary key, numero_factura varchar(64), pagos jsonb, estado text, condicion_pago text, fecha timestamptz, total_usd numeric,total_bs numeric,items jsonb);
      CREATE TABLE cash_closures(fecha text,estado text);
      CREATE TABLE bank_reconciliations(vinculado_id text);
      CREATE TABLE accounting_entries(origen_id text,documento text);
      CREATE TABLE nexoss_workspace_state(id text primary key,state jsonb,updated_at timestamptz);
      CREATE TABLE shoe_products(id text,stock integer);
      INSERT INTO shoe_products VALUES ('shoe',5);
    `);
    await client.query(CASH_TO_POS_AUDIT_SCHEMA);
    await client.query("INSERT INTO sales_transactions VALUES ('s1','MK-TEST-1',$1,'completada','contado',now(),10,9492.23,'[{\"producto_id\":\"shoe\",\"cantidad\":1}]')",[JSON.stringify([payment])]);
    await client.query("INSERT INTO nexoss_workspace_state VALUES ('current',$1,now())",[JSON.stringify({sales:[{id:'s1',pagos:[payment]}],accounts:[{nombre:'Efectivo USD',moneda:'USD',saldo:100},{nombre:'Punto de Venta',moneda:'Bs',saldo:2000}]})]);
    const correct = (bs=9492.23)=>client.query(CASH_TO_POS_CORRECTION,['s1','p1','000123',bs,'owner-example','Error de forma de pago']);
    assert.equal((await correct(9490)).rowCount,0);
    await client.query("INSERT INTO cash_closures VALUES (((now() AT TIME ZONE 'America/Caracas')::date)::text,'cerrado')");
    assert.equal((await correct()).rowCount,0);
    await client.query('DELETE FROM cash_closures');
    const result=await correct();
    assert.equal(result.rowCount,1);
    assert.equal(result.rows[0].invoice,'MK-TEST-1');
    assert.equal(result.rows[0].after_payment.cuenta,'Punto de Venta');
    const sale=(await client.query('SELECT * FROM sales_transactions')).rows[0];
    assert.equal(sale.total_usd,'10');
    assert.deepEqual(sale.items,[{producto_id:'shoe',cantidad:1}]);
    assert.equal((await client.query('SELECT stock FROM shoe_products')).rows[0].stock,5);
    const state=(await client.query('SELECT state FROM nexoss_workspace_state')).rows[0].state;
    assert.deepEqual(state.accounts.map((a:any)=>a.saldo),[90,11492.23]);
    assert.deepEqual(state.sales[0].pagos,sale.pagos);
    assert.deepEqual((await client.query('SELECT before_payment FROM nexoss_cash_to_pos_corrections')).rows[0].before_payment,payment);
    assert.equal((await correct()).rowCount,0);
    assert.equal((await client.query('SELECT count(*)::int AS n FROM nexoss_cash_to_pos_corrections')).rows[0].n,1);
  } finally {
    await client.query('ROLLBACK').catch(()=>{});
    client.release();
    await pool.end();
  }
});

test('selector de cobros reclasifica los métodos inmediatos sin alterar factura, stock ni financiación', {skip:!connectionString}, async () => {
  const {PAYMENT_METHOD_CORRECTION, PAYMENT_CORRECTION_AUDIT_SCHEMA} = await import('./paymentMethodCorrection.ts');
  const parsed = new URL(connectionString!);
  assert.ok(['127.0.0.1','localhost'].includes(parsed.hostname) && parsed.pathname === '/nexoss_test');
  const pool=new Pool({connectionString,max:1,connectionTimeoutMillis:5000});
  const client=await pool.connect();
  const schema='method_correction_'+randomUUID().replaceAll('-','');
  const methods={'Efectivo USD':'USD','Efectivo Bs':'Bs','Punto de Venta':'Bs','Pago Móvil (BDV)':'Bs','Zelle':'USD','Binance USDT':'USD','Transferencia bancaria':'Bs'};
  const accounts=Object.entries(methods).filter(([name])=>name!=='Transferencia bancaria').map(([nombre,moneda])=>({nombre,moneda,saldo:moneda==='Bs'?20000:200}));
  const amount=(currency:string)=>currency==='Bs'?9492.23:10;
  try {
    await client.query('BEGIN'); await client.query('CREATE SCHEMA '+schema); await client.query('SET LOCAL search_path='+schema+',pg_catalog');
    await client.query(`CREATE TABLE sales_transactions(id varchar(64) primary key,numero_factura varchar(64),pagos jsonb,estado text,condicion_pago text,fecha timestamptz,total_usd numeric,total_bs numeric,items jsonb);
      CREATE TABLE cash_closures(fecha text,estado text);
      CREATE TABLE bank_reconciliations(vinculado_id text);
      CREATE TABLE accounting_entries(origen_id text,documento text);
      CREATE TABLE nexoss_workspace_state(id text primary key,state jsonb,updated_at timestamptz);
      CREATE TABLE shoe_products(id text,stock integer); INSERT INTO shoe_products VALUES ('shoe',5);`);
    await client.query(PAYMENT_CORRECTION_AUDIT_SCHEMA);
    for (const [source,sourceCurrency] of Object.entries(methods)) for (const [target,targetCurrency] of Object.entries(methods)) {
      if(source===target)continue;
      const payment={id:'p1',cuenta:source,moneda:sourceCurrency,monto:amount(sourceCurrency),tasa:sourceCurrency==='Bs'?949.223:1,estado_liquidacion:'liquidado_inmediato',monto_equivalente_usd:10};
      await client.query('TRUNCATE sales_transactions,nexoss_workspace_state,nexoss_cash_to_pos_corrections');
      await client.query("INSERT INTO sales_transactions VALUES ('s1','MK-TEST',$1,'completada','contado',now(),10,9492.23,'[]')",[JSON.stringify([payment])]);
      await client.query("INSERT INTO nexoss_workspace_state VALUES ('current',$1,now())",[JSON.stringify({sales:[{id:'s1',pagos:[payment]}],accounts})]);
      const args=['s1','p1',source,sourceCurrency,target,targetCurrency,amount(targetCurrency),target.startsWith('Efectivo ')?'':'123456',target==='Transferencia bancaria'?'BNC':'','owner','Error de método'];
      const result=await client.query(PAYMENT_METHOD_CORRECTION,args);assert.equal(result.rowCount,1,source+' -> '+target);
      const after=result.rows[0].after_payment;assert.equal(after.cuenta,target);assert.equal(after.monto_equivalente_usd,10);
      const saved=(await client.query('SELECT * FROM sales_transactions')).rows[0];assert.equal(saved.total_usd,'10');assert.deepEqual(saved.items,[]);
      const state=(await client.query('SELECT state FROM nexoss_workspace_state')).rows[0].state;assert.deepEqual(state.sales[0].pagos,[after]);
      for(const account of state.accounts){const original=accounts.find(a=>a.nombre===account.nombre)!;assert.equal(account.saldo,Math.round((original.saldo-(account.nombre===source?payment.monto:0)+(account.nombre===target?after.monto:0))*100)/100);}
      assert.equal((await client.query(PAYMENT_METHOD_CORRECTION,args)).rowCount,0);assert.equal((await client.query('SELECT stock FROM shoe_products')).rows[0].stock,5);
      assert.deepEqual((await client.query('SELECT before_payment FROM nexoss_cash_to_pos_corrections')).rows[0].before_payment,payment);
    }
  } finally { await client.query('ROLLBACK').catch(()=>{});client.release();await pool.end(); }
});

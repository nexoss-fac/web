import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  EXPENSE_DEDUP_SCHEMA, EXPENSE_DUPLICATE_CONSTRAINTS, UPSERT_EXPENSE_WITH_CHECK,
} from './uniqueExpense.ts';

const table = `CREATE TABLE expenses (
  id varchar(64) PRIMARY KEY, fecha varchar(20) NOT NULL, categoria varchar(100) NOT NULL,
  descripcion text NOT NULL, beneficiario varchar(150), beneficiario_rif varchar(50),
  cuenta_origen varchar(100) NOT NULL, moneda varchar(10) NOT NULL, monto numeric(14,2) NOT NULL,
  tasa_cambio numeric(10,2) NOT NULL, monto_usd numeric(12,2) NOT NULL, monto_bs numeric(14,2) NOT NULL,
  comprobante_ref varchar(80), registrado_por varchar(100), notas text, foto_factura text,
  metodo_pago varchar(32), cuenta_transferencia_id varchar(64)
);`;
type Db = { query: (sql: string, args?: (string | number | null)[]) => Promise<{ rows: Record<string, unknown>[] }> };
const data = (id: string, ref: string | null, payee = 'Proveedor de Prueba', bank = 'BNC', rif: string | null = null) =>
  [id, '2026-12-13', 'Arrendamientos', 'Gasto ficticio', payee, rif, bank, 'Bs', 100, 40, 2.5, 100,
    ref, 'Gerencia', '', null, null, null];
const setup = async (c: Db) => {
  await c.query(table);
  await c.query(`INSERT INTO expenses(id, comprobante_ref, beneficiario, cuenta_origen, fecha, categoria, descripcion, moneda, monto, tasa_cambio, monto_usd, monto_bs)
    VALUES ('old-a','00012-34','Condóminio de Prueba','Efectivo Bs','2026-12-13','Arrendamientos','Histórico ficticio','Bs',100,40,2.5,100),
           ('old-b','0001234','Condominio de Prueba','Efectivo Bs','2026-12-13','Arrendamientos','Histórico ficticio','Bs',100,40,2.5,100)`);
  for (const stmt of EXPENSE_DEDUP_SCHEMA) await c.query(stmt);
};
const check = async (c: Db) => {
  const save = (p: ReturnType<typeof data>) => c.query(UPSERT_EXPENSE_WITH_CHECK, p);
  assert.equal((await save(data('legacy-repeat','000 1234','condominio de prueba'))).rows.length, 0);
  assert.equal((await save(data('first','TR-980','Proveedor A','Banco Nacional de Crédito (0191)'))).rows[0].inserted, true);
  assert.equal((await save(data('second','tr980','Nombre OCR distinto','BNC'))).rows.length, 0);
  assert.equal((await save(data('different','TR980','Proveedor distinto','Banesco'))).rows[0].inserted, true);
  const [a,b] = await Promise.all([save(data('no-ref-a',null)),save(data('no-ref-b',null))]);
  assert.equal(a.rows[0].inserted,true);
  assert.equal(b.rows[0].inserted,true);
  assert.equal((await save(data('first','TR980','Proveedor A','BNC'))).rows.length, 1);
  assert.equal((await c.query("SELECT count(*)::integer n FROM expenses WHERE id LIKE 'old-%'")).rows[0].n, 2);
  // Escaneo y registro manual comparten el mismo guardado. Prueba moneda y foto con esquema real.
  const scanned = data('scan-1', 'REC-2026-01', 'Beneficiario ficticio', 'BDV', 'J000000001');
  scanned[9] = 939.55;
  scanned[10] = 9.06;
  scanned[8] = scanned[11] = 8514;
  scanned[15] = 'data:image/jpeg;base64,dGVzdA==';
  scanned[16] = 'transferencia_bancaria';
  scanned[17] = 'test-account';
  assert.equal((await save(scanned)).rows[0].inserted, true);
  assert.equal((await save(scanned)).rows[0].inserted, false);
  const row = (await c.query("SELECT comprobante_ref, monto_bs::text, monto_usd::text, foto_factura, metodo_pago, cuenta_transferencia_id FROM expenses WHERE id='scan-1'")).rows[0];
  assert.equal(row.comprobante_ref, 'REC-2026-01');
  assert.equal(row.monto_bs, '8514.00');
  assert.equal(row.monto_usd, '9.06');
  assert.equal(row.foto_factura, scanned[15]);
  assert.equal(row.metodo_pago, scanned[16]);
  assert.equal(row.cuenta_transferencia_id, scanned[17]);
};

const pglite = process.env.PGLITE_ENTRY;
test('bloquea duplicados nuevos e históricos; no altera los ya existentes', {skip:!pglite}, async () => {
  const {PGlite} = await import(pathToFileURL(pglite!).href);
  const db = new PGlite();
  try { await setup(db); await check(db); } finally { await db.close(); }
});

const url = process.env.CONTROL_PLANE_TEST_DATABASE_URL;
test('PostgreSQL bloquea dos confirmaciones simultáneas y conserva independencia por empresa', {skip:!url}, async () => {
  const parsed = new URL(url!);
  assert.ok(['127.0.0.1','localhost'].includes(parsed.hostname) && parsed.pathname === '/nexoss_test');
  const [a,b] = [new pg.Client({connectionString:url}),new pg.Client({connectionString:url})];
  const schema='expense_dedup_'+randomUUID().replace(/-/g,'');
  const other=schema+'_other';
  await Promise.all([a.connect(),b.connect()]);
  try {
    await a.query(`CREATE SCHEMA ${schema}; CREATE SCHEMA ${other}`);
    await a.query(`SET search_path TO ${schema}`);
    await b.query(`SET search_path TO ${schema}`);
    await setup(a); await check(a);
    const race = await Promise.allSettled([
      a.query(UPSERT_EXPENSE_WITH_CHECK,data('r1','REF-1001')),
      b.query(UPSERT_EXPENSE_WITH_CHECK,data('r2','REF1001')),
    ]);
    const rejected=race.find(e=>e.status==='rejected');
    if(rejected?.status==='rejected') assert.ok(EXPENSE_DUPLICATE_CONSTRAINTS.has(rejected.reason.constraint));
    assert.equal((await a.query("SELECT count(*)::integer n FROM expenses WHERE id IN ('r1','r2')")).rows[0].n,1);
    await b.query(`SET search_path TO ${other}`);
    await setup(b);
    assert.equal((await b.query(UPSERT_EXPENSE_WITH_CHECK,data('r3','REF1001'))).rows[0].inserted,true);
  } finally {
    await a.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE; DROP SCHEMA IF EXISTS ${other} CASCADE`);
    await Promise.all([a.end(),b.end()]);
  }
});

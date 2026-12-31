import test from 'node:test';
import assert from 'node:assert/strict';
import { previewFitgurtDailyNotices, previewFitgurtPaymentNotices, fitgurtNoticeMailConfig, claimFitgurtNotice, finishFitgurtNotice, FITGURT_NOTICE_DELIVERY_SCHEMA, type FitgurtNoticeReader } from './fitgurtNotices.ts';
import { FITGURT_RECEIVABLE_SQL } from './vatRetentionSql.ts';

const companyId = 'd20b38eb-6cea-4b5f-85f1-b89b084e3a44';
const scope = { companyId, industryTemplate: 'food_manufacturing', connectionString: 'fake isolated connector' };
const member = { tenantId: companyId, status: 'active', role: 'admin', email: 'administration@example.test', emailVerified: true, collectionNotices: true };
const localMorning = new Date('2026-12-14T12:00:00Z');

test('before 08:00 Caracas or when not authorized, does not query the database', async () => {
  const db: FitgurtNoticeReader = { companyId, query: async () => { throw new Error('unexpected query') } };
  assert.deepEqual(await previewFitgurtDailyNotices(scope, db, [member], new Date('2026-12-14T11:59:59Z')), []);
  await assert.rejects(previewFitgurtDailyNotices({ ...scope, companyId: 'OTHER' }, db, [member], localMorning), /aislado/);
  await assert.rejects(previewFitgurtDailyNotices(scope, { ...db, companyId: 'OTHER' }, [member], localMorning), /aislado/);
  await assert.rejects(previewFitgurtDailyNotices({ ...scope, connectionString: '' }, db, [member], localMorning), /aislado/);
});

test('daily preview filters other tenants, revocations, opt-outs, and restricts Caja to a generic signal', async () => {
  const db: FitgurtNoticeReader = { companyId, query: async (_q, parameters) => {
    assert.deepEqual(parameters, ['2026-12-14']);
    return [{ invoice: 'A-10', balance: '31.10', dueDay: '2026-12-13' },
      { invoice: 'A-11', balance: '0.00', dueDay: '2026-12-11' },
      { invoice: 'A-12', balance: '50.00', dueDay: null },
      { invoice: 'A-13', balance: '3.00', dueDay: '2026-12-14' }];
  } };
  const recipients = [member,
    { ...member, role: 'cashier', email: 'caja@example.test' },
    { ...member, role: 'doctor', email: 'medico@example.test' },
    { ...member, status: 'revoked', email: 'revocado@example.test' },
    { ...member, emailVerified: false, email: 'nonverified@example.test' },
    { ...member, collectionNotices: false, email: 'off@example.test' },
    { ...member, tenantId: 'OTHER', email: 'outside@example.test' }];
  const result = await previewFitgurtDailyNotices(scope, db, recipients, localMorning, true);
  assert.deepEqual(result.map(r => r.recipient), [member.email, 'caja@example.test']);
  assert.match(result[0].message.text, /vencida\(s\) con saldo: USD 31\.10/);
  assert.match(result[0].message.text, /1 factura\(s\) vence\(n\) hoy/);
  assert.match(result[0].message.text, /1 factura\(s\) a crédito con saldo no tienen vencimiento/);
  assert.doesNotMatch(result[0].message.text, /A-11|A-12|A-13/);
  assert.doesNotMatch(result[1].message.text, /31\.10|A-10|vencida/);
  assert.deepEqual(result.map(r => r.stableKey), (await previewFitgurtDailyNotices(scope, db, recipients, new Date('2026-12-14T15:00:00Z'), true)).map(r => r.stableKey));
  assert.notEqual(result[0].stableKey, result[1].stableKey);
});

test('cash notice requires one committed cash entry and shows tax withheld separately', async () => {
  const fixture = { paymentId: 'p-1', invoice: 'A-10', amount: '5.00', cashTotal: '20.00', withheld: '3.00', balance: '17.00' };
  const db: FitgurtNoticeReader = { companyId, query: async (_q, [id]) => id === 'p-1' ? [fixture] : [] };
  const [r] = await previewFitgurtPaymentNotices(scope, db, [member], 'p-1');
  assert.match(r.message.text, /Pago confirmado: USD 5\.00/);
  assert.match(r.message.text, /Total recibido: USD 20\.00. Retención de IVA: USD 3\.00/);
  assert.match(r.message.text, /Saldo pendiente al emitir el aviso: USD 17\.00/);
  assert.deepEqual(await previewFitgurtPaymentNotices(scope, db, [member], 'certificate-1'), []);
  const [closed] = await previewFitgurtPaymentNotices(scope, { companyId, query: async () => [{ ...fixture, balance: 0 }] }, [member], 'p-1');
  assert.match(closed.message.subject, /saldada/);
  assert.equal(closed.stableKey, r.stableKey);
  assert.equal(fitgurtNoticeMailConfig({ MAIL_PROVIDER: 'smtp', MAIL_OPERATIONAL_PROVIDER: 'resend', MAIL_FROM_NOTICES: 'avisos@example.test', MAIL_FROM: 'invite@example.test' }).from, 'avisos@example.test');
});

const pgliteModule = process.env.NEXOSS_TEST_PGLITE_MODULE;
test('SQL returns isolated actual remaining balances from cash plus IVA, excludes cancelled/Cashea, does not invent due dates', { skip: !pgliteModule }, async () => {
  const { PGlite } = await import(pgliteModule!);
  const local = new PGlite();
  try {
    await local.exec(`
      CREATE TABLE sales_transactions (id text PRIMARY KEY, numero_factura text, total_usd numeric, estado text, condicion_pago text, pagos jsonb);
      CREATE TABLE nexoss_dispatch_followups (sale_id text PRIMARY KEY, due_at timestamptz);
      CREATE TABLE nexoss_collection_payments (id text PRIMARY KEY, sale_id text, amount_usd numeric);
      CREATE TABLE nexoss_vat_retentions_received (id text PRIMARY KEY, sale_id text, amount_usd numeric, amount_bs numeric);
      ${FITGURT_RECEIVABLE_SQL}
      INSERT INTO sales_transactions VALUES
        ('a','F101',110,'completada','credito','[{"monto_equivalente_usd":10}]'),
        ('b','F102',120,'anulada','credito','[]'),
        ('c','F103',100,'completada','credito','[{"cuenta":"Cashea","monto_equivalente_usd":30}]'),
        ('d','F104',50,'completada','credito','[{"monto_equivalente_usd":50}]'),
        ('e','F105',40,'completada','credito','[]'),
        ('f','F106',20,'completada','credito','[]');
      INSERT INTO nexoss_dispatch_followups VALUES
        ('a','2026-12-14T03:30:00Z'), ('b','2026-12-13T03:30:00Z'),('c','2026-12-13T03:30:00Z'),
        ('d','2026-12-13T03:30:00Z'), ('f','2026-12-14T04:30:00Z');
      INSERT INTO nexoss_collection_payments VALUES ('p-1','a',15),('p-2','b',6);
      INSERT INTO nexoss_vat_retentions_received VALUES ('r-1','a',5,5000);
    `);
    const db: FitgurtNoticeReader = { companyId, query: async (q, args) => (await local.query(q, args)).rows };
    const [digest] = await previewFitgurtDailyNotices(scope, db, [member], localMorning, true);
    assert.match(digest.message.text, /1 factura\(s\) vencida\(s\) con saldo: USD 80\.00/);
    assert.match(digest.message.text, /F101 · venció el 2026-12-13/);
    assert.doesNotMatch(digest.message.text, /F102|F103|F104|F105|F106/);
    assert.match(digest.message.text, /1 factura\(s\) vence\(n\) hoy/);
    assert.match(digest.message.text, /1 factura\(s\) a crédito con saldo no tienen vencimiento/);
    const [abono] = await previewFitgurtPaymentNotices(scope, db, [member], 'p-1');
    assert.match(abono.message.text, /Pago confirmado: USD 15\.00/);
    assert.match(abono.message.text, /Total recibido: USD 25\.00. Retención de IVA: USD 5\.00/);
    assert.deepEqual(await previewFitgurtPaymentNotices(scope, db, [member], 'p-2'), []);
    assert.deepEqual(await previewFitgurtPaymentNotices(scope, db, [member], 'r-1'), []);
  } finally { await local.close(); }
});

test('staged ledger claims a notification once across concurrent workers and does not blindly resend uncertain sends', { skip: !pgliteModule }, async () => {
  const { PGlite } = await import(pgliteModule!);
  const local = new PGlite();
  try {
    await local.exec(FITGURT_NOTICE_DELIVERY_SCHEMA);
    const db: FitgurtNoticeReader = { companyId, query: async (q, args) => (await local.query(q, args)).rows };
    const key = 'a'.repeat(64), second = 'b'.repeat(64);
    const claims = await Promise.all([claimFitgurtNotice(scope, db, key), claimFitgurtNotice(scope, db, key)]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(await finishFitgurtNotice(scope, db, key, 'needs_review'), true);
    assert.equal(await finishFitgurtNotice(scope, db, key, 'sent'), false);
    assert.equal(await claimFitgurtNotice(scope, db, key), false);
    assert.equal(await claimFitgurtNotice(scope, db, second), true);
    assert.equal(await finishFitgurtNotice(scope, db, second, 'sent'), true);
    assert.equal(await claimFitgurtNotice(scope, db, second), false);
    assert.equal(await claimFitgurtNotice(scope, db, 'invalid'), false);
  } finally { await local.close(); }
});

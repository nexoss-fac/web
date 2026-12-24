import test from 'node:test';
import assert from 'node:assert/strict';
import { createFitgurtNoticeDelivery } from './fitgurtNoticeDelivery.ts';
import { collectionDailyNoticeSql, collectionPaymentNoticeSql, type FitgurtNoticeReader } from './fitgurtNotices.ts';

const companyId = 'd20b38eb-6cea-4b5f-85f1-b89b084e3a44';
const scope = { companyId, industryTemplate: 'food_manufacturing', connectionString: 'fixture only' };
const env = {
  NEXOSS_FITGURT_NOTICE_DELIVERY: 'true',
  NEXOSS_FITGURT_NOTICE_ADMIN_TO: 'office@example.test',
  NEXOSS_FITGURT_NOTICE_SELLER_TO: 'field@example.test',
  MAIL_FROM: 'invitations@example.test',
  MAIL_OPERATIONAL_PROVIDER: 'resend',
  MAIL_FROM_NOTICES: 'notices@example.test',
  MAIL_PROVIDER: 'smtp',
  RESEND_API_KEY: 'fake',
};
const paymentId = 'committed-01';
const fixturePayment = { paymentId, invoice: 'INV-112', amount: '31.09', cashTotal: '43.74', withheld: '13.52', balance: '18.55' };
function setup(errorFor = '', current = '2026-12-14T12:00:00Z') {
  const out = { selects: 0, mail: [] as Array<Record<string, unknown>>, states: new Map<string,string>() };
  const db: FitgurtNoticeReader = { companyId, async query(sql, params) {
    if (sql === collectionDailyNoticeSql) { out.selects += 1; return [{ ...fixturePayment, dueDay: '2026-12-13' }]; }
    if (sql === collectionPaymentNoticeSql) { out.selects += 1; return params[0] === paymentId ? [fixturePayment] : []; }
    const key = String(params[0]);
    if (sql.startsWith('INSERT INTO nexoss_fitgurt_notice_delivery')) {
      if (out.states.has(key)) return [];
      out.states.set(key, 'claimed');
      return [{ notice_key: key }];
    }
    if (sql.startsWith('UPDATE nexoss_fitgurt_notice_delivery') && out.states.get(key) === 'claimed') {
      out.states.set(key, String(params[1]));
      return [{ notice_key: key }];
    }
    throw new Error('unexpected query');
  } };
  const mailDeps = { fetch: (async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails');
    const message = JSON.parse(String(init?.body));
    out.mail.push(message);
    if (message.to?.[0] === errorFor) throw new Error('simulated uncertain send');
    return new Response('{}', {status: 200});
  }) satisfies typeof fetch };
  return { out, boot: { env: { ...env }, scope: { ...scope }, db, clock: () => new Date(current), mailDeps } };
}

test('defaults to no work without explicit server opt-in', async () => {
  const { out, boot } = setup();
  const worker = createFitgurtNoticeDelivery({ ...boot, env: {} });
  assert.equal((await worker.runDaily()).status, 'disabled');
  assert.equal((await worker.runCommittedPayment(paymentId)).status, 'disabled');
  assert.equal(out.selects, 0);
  assert.equal(out.mail.length, 0);
});

test('requires valid separate addresses and an isolated Fitgurt scope at construction', () => {
  const { boot } = setup();
  for (const seller of ['', 'Seller <seller@example.test>', 'a@example.test,b@example.test', 'a@example.test\nCc: b@example.test',
    'Office@Example.test']) {
    assert.throws(() => createFitgurtNoticeDelivery({ ...boot, env: { ...boot.env, NEXOSS_FITGURT_NOTICE_SELLER_TO: seller } }), /operativo|buzones/);
  }
  assert.throws(() => createFitgurtNoticeDelivery({ ...boot, env: { ...boot.env,
    NEXOSS_FITGURT_NOTICE_ADMIN_TO: 'localoffice@gmail.com',
    NEXOSS_FITGURT_NOTICE_SELLER_TO: 'local.office+notice@googlemail.com' } }), /buzones/);
  assert.throws(() => createFitgurtNoticeDelivery({ ...boot, scope: { ...scope, companyId: 'OTHER' } }), /aislado de Fitgurt/);
  assert.throws(() => createFitgurtNoticeDelivery({ ...boot, db: { ...boot.db, companyId: 'OTHER' } }), /aislado de Fitgurt/);
  assert.throws(() => createFitgurtNoticeDelivery({ ...boot, env: { ...boot.env, MAIL_FROM_NOTICES: '' } }), /remitente/);
});

test('administration receives details, salesperson gets only a signal; job arguments cannot alter either', async () => {
  const { out, boot } = setup();
  const worker = createFitgurtNoticeDelivery(boot);
  boot.env.NEXOSS_FITGURT_NOTICE_ADMIN_TO = 'redirect@example.test';
  boot.scope.companyId = 'OTHER';
  const fakePayload = { to: 'external@example.test', tenant: 'OTHER', role: 'admin', now: '2026-12-01' };
  const run = worker.runDaily as (...args: unknown[]) => ReturnType<typeof worker.runDaily>;
  const result = await run(fakePayload);
  assert.deepEqual(result, { status: 'processed', planned: 2, accepted: 2, skipped: 0, review: 0 });
  assert.deepEqual(out.mail.map(m => m.to), [['office@example.test'], ['field@example.test']]);
  assert.deepEqual(out.mail.map(m => m.from), ['notices@example.test','notices@example.test']);
  assert.match(String(out.mail[0].text), /INV-112/);
  assert.match(String(out.mail[0].text), /USD 18\.55/);
  assert.doesNotMatch(JSON.stringify(out.mail[1]), /INV-112|18\.55|2026-12-13|USD|vencid|saldo|factura/i);
});

test('no digest before 08:00 Caracas; uncommitted events and payload objects do not send', async () => {
  const { boot, out } = setup('', '2026-12-14T11:59:59Z');
  const worker = createFitgurtNoticeDelivery(boot);
  assert.equal((await worker.runDaily()).accepted, 0);
  assert.equal(out.selects, 0);
  assert.equal((await worker.runCommittedPayment('missing')).accepted, 0);
  assert.equal((await worker.runCommittedPayment({ PaymentId: paymentId, To: 'extra@example.test' } as unknown as string)).accepted, 0);
  assert.equal(out.mail.length, 0);
});

test('concurrent and repeated runs do not duplicate mail and uncertainty requires review', async () => {
  const { boot, out } = setup('field@example.test');
  const jobs = [createFitgurtNoticeDelivery(boot), createFitgurtNoticeDelivery(boot)];
  const results = await Promise.all(jobs.map(j => j.runCommittedPayment(paymentId)));
  assert.equal(results.reduce((n,r) => n+r.accepted,0), 1);
  assert.equal(results.reduce((n,r) => n+r.skipped,0), 2);
  assert.equal(results.reduce((n,r) => n+r.review,0), 1);
  assert.equal(out.mail.length, 2);
  assert.deepEqual([...out.states.values()].sort(), ['needs_review','sent']);
  const r = await createFitgurtNoticeDelivery(boot).runCommittedPayment(paymentId);
  assert.equal(r.skipped, 2);
  assert.equal(out.mail.length, 2);
  assert.match(String(out.mail.find(m => (m.to as string[])[0] === 'office@example.test')?.text), /Retención de IVA: USD 13\.52/);
  assert.doesNotMatch(String(out.mail.find(m => (m.to as string[])[0] === 'field@example.test')?.text), /INV-112|USD|saldo/i);
});

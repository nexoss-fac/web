/** Staging building blocks only: no route, setup, cron, or network sends. */
import { createHash } from 'node:crypto';
import { usesIsolatedVatStorage } from './vatCompanyPolicy.ts';
import { readMailConfig, type MailMessage } from '../mail/mailer.ts';

const FITGURT_ID = 'd20b38eb-6cea-4b5f-85f1-b89b084e3a44';
const TZ = 'America/Caracas';
export type FitgurtNoticeScope = { companyId: string; industryTemplate: 'food_manufacturing' | string; connectionString?: string };
type Invoice = { invoice: string; cashTotal: string | number; withheld: string | number; balance: string | number; dueDay: string | null };
type Payment = Omit<Invoice, 'dueDay'> & { paymentId: string; amount: string | number };
type Member = {
  tenantId: string;
  status: string;
  role: string;
  email: string;
  emailVerified: boolean;
  collectionNotices: boolean;
};
type EmailSource = 'cash' | 'daily';
export type NoticePreview = { recipient: string; stableKey: string; message: MailMessage };
type Envelope = { subject: string; detail: string; signal: string };
type Planner = (kind: EmailSource, event: string, envelope: Envelope) => NoticePreview[];
type DestinationVisibility = 'detail' | 'signal';
export type FitgurtNoticeReader = {
  /** Construct only from the independently resolved Fitgurt tenant database, never from the global database. */
  companyId: string;
  query: (query: string, params: unknown[]) => Promise<Record<string, unknown>[]>;
};

const CREDIT = `s.condicion_pago = 'credito'
 AND COALESCE(s.estado, 'completada') = 'completada'
 AND s.total_usd > 0
 AND NOT EXISTS (
   SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.pagos) = 'array' THEN s.pagos ELSE '[]'::jsonb END) p
   WHERE COALESCE(p->>'cuenta','') ILIKE '%cashea%' OR p->>'estado_liquidacion' = 'pendiente_banco'
 )`;
const PARTS = `round(parts.cash_usd, 2) AS "cashTotal",
 round(parts.vat_usd, 2) AS withheld,
 greatest(0, round(s.total_usd - parts.cash_usd - parts.vat_usd, 2)) AS balance`;

// The existing Fitgurt SQL ledger credits cash and IVA separately. Absence of this ledger
// must stop notices, never fall back to initial payments only or treat failed reads as zero.
export const collectionDailyNoticeSql = `
 SELECT s.numero_factura AS invoice, ${PARTS}, (f.due_at AT TIME ZONE 'America/Caracas')::date::text AS "dueDay"
 FROM sales_transactions s
 CROSS JOIN LATERAL public.nexoss_receivable_parts(s.id,s.pagos) parts
 LEFT JOIN nexoss_dispatch_followups f ON f.sale_id = s.id
 WHERE ${CREDIT}
 AND round(s.total_usd-parts.cash_usd-parts.vat_usd,2)>0
 AND (f.due_at IS NULL OR (f.due_at AT TIME ZONE 'America/Caracas')::date <= $1::date + 3)
 ORDER BY f.due_at NULLS LAST, s.id
`;
export const collectionPaymentNoticeSql = `
 SELECT p.id AS "paymentId", p.amount_usd AS amount, s.numero_factura AS invoice, ${PARTS}
 FROM nexoss_collection_payments p JOIN sales_transactions s ON s.id=p.sale_id
 CROSS JOIN LATERAL public.nexoss_receivable_parts(s.id,s.pagos) parts
 WHERE ${CREDIT} AND p.id=$1 AND p.amount_usd>0
`;

export function assertFitgurtNoticeScope(scope: FitgurtNoticeScope, db: FitgurtNoticeReader) {
  if (scope.companyId !== FITGURT_ID || db.companyId !== FITGURT_ID
      || !usesIsolatedVatStorage(scope as Parameters<typeof usesIsolatedVatStorage>[0])
      || scope.industryTemplate !== 'food_manufacturing') throw new Error('Los avisos requieren acceso al entorno aislado de Fitgurt.');
}

function dayInCaracas(now: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { day: `${part('year')}-${part('month')}-${part('day')}`, hour: Number(part('hour')) };
}
const validDay = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const safeInvoice = (v: unknown) => typeof v === 'string' && /^[\p{L}\d._/-]{1,60}$/u.test(v) ? v : 'Consulta el número en NEXOSS';
const validEmail = (v: string) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(v);
const trimMoney = (v: unknown) => (typeof v === 'number' || (typeof v === 'string' && /^\d{1,14}(?:\.\d{1,2})?$/.test(v))) && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : NaN;
const currency = (v: number) => 'USD ' + v.toFixed(2);
const cents = (v: unknown) => Math.round(trimMoney(v) * 100);
const escape = (s: string) => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

function memberPlanner(members: readonly Member[]): Planner {
  const filtered = new Map<string, DestinationVisibility>();
  for (const m of members) {
    if (m.tenantId !== FITGURT_ID || m.status !== 'active' || m.emailVerified !== true || m.collectionNotices !== true || typeof m.email !== 'string') continue;
    const recipient = m.email.trim().toLowerCase();
    if (!validEmail(recipient)) continue;
    // Do not upgrade the cashier's permissions by proxy. Restricted details remain
    // with roles already authorized for the credit and collection destinations.
    if (m.role === 'admin' || m.role === 'owner') filtered.set(recipient, 'detail');
    else if (m.role === 'cashier' && !filtered.has(recipient)) filtered.set(recipient, 'signal');
  }
  return (kind, event, envelope) => draftMessages(kind, event, envelope, filtered);
}

function draftMessages(kind: EmailSource, event: string, envelope: Envelope, filtered: ReadonlyMap<string, DestinationVisibility>): NoticePreview[] {
  return [...filtered].map(([recipient, visibility]) => {
    const text = visibility === 'detail' ? envelope.detail : envelope.signal;
    const stableKey = createHash('sha256').update(JSON.stringify([FITGURT_ID, kind, event, recipient])).digest('hex');
    return { recipient, stableKey, message: { to: recipient, subject: visibility === 'detail' ? envelope.subject : 'Fitgurt · Aviso de operación',
      text, html: `<div>${escape(text).replaceAll('\n', '<br>')}</div>` } };
  });
}

// Intended for an independent scheduled runner or explicit staging preview.
// Before 08:00 local, there is nothing to schedule for the current Caracas day.
// After that time, a retry can safely plan the same key. A durable delivery
// journal must claim the key before sending and record each recipient separately.
export async function previewFitgurtDailyNotices(scope: FitgurtNoticeScope, db: FitgurtNoticeReader, members: readonly Member[],
  now = new Date(), includeUpcoming = false): Promise<NoticePreview[]> {
  return planDailyNotice(scope, db, memberPlanner(members), now, includeUpcoming);
}

async function planDailyNotice(scope: FitgurtNoticeScope, db: FitgurtNoticeReader, plan: Planner,
  now: Date, includeUpcoming: boolean): Promise<NoticePreview[]> {
  assertFitgurtNoticeScope(scope, db);
  const { day, hour } = dayInCaracas(now);
  if (!validDay(day) || hour < 8) return [];
  const upcomingEnd = new Date(Date.parse(day) + 3 * 86400000).toISOString().slice(0, 10);
  const rows = await db.query(collectionDailyNoticeSql, [day]) as Invoice[];
  let overdue = 0, upcoming = 0, undispatched = 0, overdueCents = 0;
  const examples: string[] = [];
  for (const r of rows) {
    const balance = cents(r.balance);
    if (!Number.isSafeInteger(balance) || balance <= 0) continue;
    if (r.dueDay === null) { undispatched += 1; continue; }
    if (!validDay(r.dueDay)) continue;
    if (r.dueDay < day) {
      overdue += 1; overdueCents += balance;
      if (examples.length < 12) examples.push(`Factura ${safeInvoice(r.invoice)} · venció el ${r.dueDay} · saldo ${currency(balance / 100)}.`);
    } else if (r.dueDay <= upcomingEnd) upcoming += 1;
  }
  if (!overdue && !undispatched && !(includeUpcoming && upcoming)) return [];
  const sections = [`Cobranza al ${day} (hora de Venezuela).`];
  if (overdue) sections.push(`${overdue} factura(s) vencida(s) con saldo: ${currency(overdueCents / 100)}.`, ...examples);
  if (overdue > examples.length) sections.push('Consulta las demás en Cobranza.');
  if (includeUpcoming && upcoming) sections.push(`${upcoming} factura(s) vence(n) hoy o en los próximos 3 días.`);
  if (undispatched) sections.push(`${undispatched} factura(s) a crédito con saldo no tienen vencimiento registrado. No se cuentan como vencidas.`);
  sections.push('Abre Cobranza en NEXOSS con una cuenta autorizada de Fitgurt.');
  return plan('daily', day, { subject: 'Fitgurt · Resumen de cobranza', detail: sections.join('\n'),
    signal: 'Hay un resumen interno de Fitgurt. Administración tiene el detalle.' });
}

export async function previewFitgurtPaymentNotices(scope: FitgurtNoticeScope, db: FitgurtNoticeReader, members: readonly Member[],
  committedPaymentId: string): Promise<NoticePreview[]> {
  return planPaymentNotice(scope, db, memberPlanner(members), committedPaymentId);
}

async function planPaymentNotice(scope: FitgurtNoticeScope, db: FitgurtNoticeReader, plan: Planner,
  committedPaymentId: string): Promise<NoticePreview[]> {
  assertFitgurtNoticeScope(scope, db);
  if (typeof committedPaymentId !== 'string' || !/^[A-Za-z0-9._:-]{1,180}$/.test(committedPaymentId)) return [];
  const rows = await db.query(collectionPaymentNoticeSql, [committedPaymentId]) as Payment[];
  const row = rows.length === 1 && rows[0].paymentId === committedPaymentId ? rows[0] : null;
  if (!row) return [];
  const [amount, cashTotal, withheld, balance] = [row.amount, row.cashTotal, row.withheld, row.balance].map(trimMoney);
  if (![amount, cashTotal, withheld, balance].every(Number.isFinite) || amount <= 0) return [];
  const settled = balance === 0;
  const detail = [`Factura ${safeInvoice(row.invoice)}. Pago confirmado: ${currency(amount)}.`,
    `Total recibido: ${currency(cashTotal)}. Retención de IVA: ${currency(withheld)} (no es un cobro).`,
    settled ? 'La factura quedó saldada.' : `Saldo pendiente al emitir el aviso: ${currency(balance)}.`,
    'Abre Cobranza en NEXOSS con una cuenta autorizada de Fitgurt.'].join('\n');
  return plan('cash', committedPaymentId, { subject: settled ? 'Fitgurt · Factura saldada' : 'Fitgurt · Abono confirmado',
    detail, signal: 'Se actualizó un cobro de Fitgurt. Administración tiene el detalle.' });
}

/** Resolve the #160 sender explicitly if later wired into a staging delivery runner. */
export function fitgurtNoticeMailConfig(env?: Record<string, string | undefined>) {
  return readMailConfig(env, 'notices');
}

/** Install explicitly via migration on the dedicated tenant database, not during a read. */
export const FITGURT_NOTICE_DELIVERY_SCHEMA = `
 CREATE TABLE IF NOT EXISTS nexoss_fitgurt_notice_delivery (
   notice_key text PRIMARY KEY CHECK (notice_key ~ '^[a-f0-9]{64}$'),
   state text NOT NULL CHECK (state IN ('claimed','sent','needs_review')),
   claimed_at timestamptz NOT NULL DEFAULT now(),
   finished_at timestamptz
 )`;

/**
 * Atomic at-most-once guard for a future worker, including simultaneous runs.
 * A crashed/ambiguous send must stay blocked pending provider review, not be
 * blindly retried. This table contains no addresses, customer IDs, or amounts.
 */
export async function claimFitgurtNotice(scope: FitgurtNoticeScope, db: FitgurtNoticeReader, stableKey: string): Promise<boolean> {
  assertFitgurtNoticeScope(scope, db);
  if (!/^[a-f0-9]{64}$/.test(stableKey)) return false;
  const rows = await db.query(`INSERT INTO nexoss_fitgurt_notice_delivery(notice_key,state)
    VALUES($1,'claimed') ON CONFLICT (notice_key) DO NOTHING RETURNING notice_key`, [stableKey]);
  return rows.length === 1;
}

export async function finishFitgurtNotice(scope: FitgurtNoticeScope, db: FitgurtNoticeReader, stableKey: string,
  outcome: 'sent' | 'needs_review'): Promise<boolean> {
  assertFitgurtNoticeScope(scope, db);
  if (!/^[a-f0-9]{64}$/.test(stableKey) || !['sent','needs_review'].includes(outcome)) return false;
  const rows = await db.query(`UPDATE nexoss_fitgurt_notice_delivery SET state=$2, finished_at=now()
    WHERE notice_key=$1 AND state='claimed' RETURNING notice_key`, [stableKey,outcome]);
  return rows.length === 1;
}

function mailboxKey(email: string): string {
  const [local, domain] = email.split('@');
  // Gmail/googlemail deliver periods and + suffixes to the same account.
  return domain === 'gmail.com' || domain === 'googlemail.com'
    ? `${local.split('+')[0].replaceAll('.', '')}@gmail.com` : email;
}

function configuredEmail(value: string | undefined): string {
  const email = (value ?? '').trim().toLowerCase();
  if (email.length > 254 || !validEmail(email) || /[():"\\/\x00-\x20\x7f]/.test(email)) throw new Error('Destinatario operativo de Fitgurt inválido.');
  return email;
}

/** Build once on the trusted scheduler side; never accept credentials, scope or destinations from its request. */
export function configuredFitgurtNoticePlanner(
  scope: FitgurtNoticeScope, db: FitgurtNoticeReader, config: { administration: string; salesperson: string },
) {
  assertFitgurtNoticeScope(scope, db);
  const admin = configuredEmail(config.administration);
  const seller = configuredEmail(config.salesperson);
  if (mailboxKey(admin) === mailboxKey(seller)) throw new Error('Administración y ventas requieren buzones distintos.');
  const destinations = new Map<string, DestinationVisibility>([[admin, 'detail'], [seller, 'signal']]);
  const plan: Planner = (kind, event, envelope) => draftMessages(kind, event, envelope, destinations);
  return {
    daily: (now: Date, includeUpcoming: boolean) => planDailyNotice(scope, db, plan, now, includeUpcoming),
    payment: (paymentId: string) => planPaymentNotice(scope, db, plan, paymentId),
  };
}

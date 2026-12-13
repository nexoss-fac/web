import { createHash } from 'node:crypto';
import type { MailMessage } from '../mail/mailer.ts';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';

const TZ = 'America/Caracas';
const LINK = 'https://nexoss.site/';
type CashMethod = { cuenta: string; moneda: 'USD'|'Bs'; monto: number };
type Reader = {
  /** This query must be bound to the independently resolved MAKD Shop tenant, never the global DB. */
  companyId: string;
  query(sql: string, params: unknown[]): Promise<Record<string, unknown>[]>;
};
type Member = { tenantId: string; status: string; role: string; email: string; emailVerified: boolean; cashCloseNotices: boolean };
export const MAKD_DAILY_CLOSE_READ = `
  SELECT total_ventas_usd::text AS usd, total_ventas_bs::text AS bs,
         data->>'cantidad_transacciones' AS transactions, data->'desglose_cuentas' AS methods
    FROM cash_closures
   WHERE fecha=$1 AND estado='cerrado' AND data IS NOT NULL
   ORDER BY created_at DESC, id DESC LIMIT 2
`;

export function dueCashCloseDay(now: Date): string | null {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const find = (type: string) => parts.find(p => p.type === type)?.value;
  return Number(find('hour')) >= 20 ? [find('year'), find('month'), find('day')].join('-') : null;
}
const isAmount = (value: unknown) => (typeof value === 'number' || typeof value === 'string' && /^\d{1,15}(\.\d{1,2})?$/.test(value)) && Number.isFinite(Number(value)) && Number(value) >= 0;
const fmt = (n: unknown) => Number(n).toFixed(2);

export async function previewMakdCashClose(db: Reader, members: readonly Member[], now = new Date()) {
  if (db.companyId !== MAKD_CREDIT_COMPANY_ID) throw new Error('No se permite consultar el cierre fuera de MAKD Shop.');
  const day = dueCashCloseDay(now);
  if (!day) return [];
  const recipients = [...new Set(members.filter(m => m.tenantId === MAKD_CREDIT_COMPANY_ID &&
    m.status === 'active' && ['owner','admin','cashier'].includes(m.role) && m.emailVerified && m.cashCloseNotices)
    .map(m => m.email.trim().toLowerCase()).filter(e => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(e)))];
  if (!recipients.length) return [];
  const rows = await db.query(MAKD_DAILY_CLOSE_READ, [day]);
  const row = rows[0];
  const subject = !row ? `MAKD Shop | Cierre pendiente · ${day}`
    : rows.length > 1 ? `MAKD Shop | Cierre por revisar · ${day}` : `MAKD Shop | Cierre de caja · ${day}`;
  let body: string;
  if (!row) body = 'Hasta el momento no hay un cierre guardado para este día. Este aviso no da por cerrada la caja.';
  else if (rows.length > 1) body = 'Hay más de un cierre guardado para el mismo día. Revisa el arqueo en NEXOSS; este aviso no sumó esos cierres.';
  else {
    if (!isAmount(row.usd) || !isAmount(row.bs) || !/^\d{1,9}$/.test(String(row.transactions))
        || !Array.isArray(row.methods)) throw new Error('No se pudo verificar el cierre guardado.');
    const cash: string[] = [];
    for (const m of row.methods as CashMethod[]) {
      if (!m || typeof m.cuenta !== 'string' || !['USD','Bs'].includes(m.moneda) || !isAmount(m.monto))
        throw new Error('El desglose del cierre necesita revisión.');
      const label = m.cuenta.normalize('NFKC').trim().slice(0, 45);
      if (!/^[\p{L}\p{M} ()-]+$/u.test(label) || /cashea|cr[eé]dit|financ|apartado/i.test(label)) continue;
      cash.push(`${label}: ${m.moneda} ${fmt(m.monto)}`);
    }
    body = `Ventas registradas: USD ${fmt(row.usd)} / Bs ${fmt(row.bs)}. Transacciones: ${row.transactions}.\n`
      + (cash.length ? 'Pagos por método registrados en el arqueo:\n' + cash.join('\n') + '\n' : '')
      + 'Consulta el saldo de Cashea por conciliar en Reportes > Cashea. No está incluido como efectivo recibido en este correo.';
  }
  return recipients.map(recipient => {
    const stableKey = createHash('sha256').update(JSON.stringify([MAKD_CREDIT_COMPANY_ID, 'cash-close', day, recipient])).digest('hex');
    const text = `${body}\n\nAbre NEXOSS y elige MAKD Shop para ver el detalle: ${LINK}`;
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const message: MailMessage = { to: recipient, subject, text, html: '<div>' + escaped.replaceAll('\n', '<br>') + '</div>' };
    return { stableKey, message };
  });
}

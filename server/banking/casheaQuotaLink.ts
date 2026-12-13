import type { CasheaAbono, SalePayment } from '../../src/types.ts';
import { canLinkCasheaRow, casheaDetails, cents, invoiceKey, isCasheaPayment, CASHEA_QUOTA_LINK } from '../../src/domain/casheaExistingMovement.ts';

type Row = Record<string, any>;
export type CasheaQuery = (sql: string, params?: any[]) => Promise<{ rows: Row[]; rowCount?: number | null }>;
export class CasheaReviewRequired extends Error {}

const reject = (reason: string): never => { throw new CasheaReviewRequired(reason); };
const refKey = (value: unknown) => String(value ?? '').trim().toUpperCase();
const day = (value: unknown) => String(value ?? '').slice(0, 10);
const validDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export function parseQuotaEvidence(body: Row) {
  if (!body || typeof body.saleId !== 'string' || !body.saleId.trim() || body.saleId.length > 64
    || typeof body.order !== 'string' || !body.order.trim() || body.order.length > 120
    || typeof body.reference !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,59}$/.test(body.reference.trim())
    || !validDay(body.date) || !cents(body.amountBs)) return null;
  return { saleId: body.saleId.trim(), order: body.order.trim(), reference: body.reference.trim(), date: body.date, amountBs: cents(body.amountBs)! };
}

export type QuotaEvidence = NonNullable<ReturnType<typeof parseQuotaEvidence>>;

export function planCasheaQuota(mov: Row, sale: Row, evidence: QuotaEvidence, actor: string, equivalence?: Readonly<{order:string; source:string; target:string}>) {
  const detail = casheaDetails(mov.notas);
  if (!detail || !canLinkCasheaRow(mov))
    return reject('Este movimiento no es una cuota pendiente apta para vincular. Las iniciales y los registros ya conciliados no se vuelven a aplicar.');
  if (detail.orden !== evidence.order || (equivalence
    ? equivalence.order !== evidence.order || invoiceKey(detail.factura) !== invoiceKey(equivalence.source) || invoiceKey(sale.numero_factura) !== invoiceKey(equivalence.target)
    : invoiceKey(detail.factura) !== invoiceKey(sale.numero_factura)))
    return reject('La orden del portal o la factura no coincide con este movimiento.');
  if (refKey(mov.referencia) !== refKey(evidence.reference) || /^CASHEA-/i.test(mov.referencia)
    || day(mov.fecha) !== evidence.date || day(detail.fecha) !== evidence.date
    || cents(mov.monto_bs) !== evidence.amountBs || detail.depositCents !== evidence.amountBs)
    return reject('La referencia, fecha o monto en Bs del extracto no coincide con el movimiento importado.');
  if (!Number.isFinite(detail.rate) || detail.rate <= 0)
    return reject('La liquidación no conserva una tasa histórica válida.');
  if (sale.estado === 'anulada' || !Array.isArray(sale.pagos) || !validDay(day(sale.fecha instanceof Date ? sale.fecha.toISOString() : sale.fecha))
    || day(sale.fecha instanceof Date ? sale.fecha.toISOString() : sale.fecha) > evidence.date)
    return reject('La fecha o el estado de la venta requiere revisión.');
  const payments = sale.pagos as SalePayment[];
  const financed = payments.filter(p => isCasheaPayment(p?.cuenta));
  if (financed.length !== 1) return reject('La factura no tiene un único pago Cashea identificable. Revisa la orden.');
  const payment = financed[0];
  if (!payment.id || payment.estado_liquidacion === 'conciliado_en_banco' || sale.estado_cashea === 'conciliado_total')
    return reject('El financiamiento ya está conciliado o requiere revisión.');
  const principal = cents(payment.monto_equivalente_usd);
  const history: CasheaAbono[] = Array.isArray(sale.cashea_abonos) ? sale.cashea_abonos : [];
  let paid = 0;
  for (const previous of history) {
    const applied = cents(previous.monto_aplicado_usd);
    if (!applied || previous.orden?.trim() !== detail.orden || /^0(?:\D|$)/.test(previous.cuota)
      || (previous.pago_cashea_id && previous.pago_cashea_id !== payment.id))
      return reject('El historial anterior no coincide con esta orden. Revisa la factura antes de continuar.');
    if (refKey(previous.referencia) === refKey(mov.referencia))
      return reject('La referencia ya figura en el historial de abonos.');
    paid += applied;
  }
  const recorded = cents(sale.total_cashea_pendiente_usd);
  if (principal === null || recorded === null || recorded <= 0 || principal - paid !== recorded)
    return reject('El saldo guardado no cuadra con el financiamiento y los abonos anteriores.');
  const assigned = detail.assignedCents!;
  if (assigned > recorded) return reject('La cuota supera el saldo pendiente. No se aplicó ningún importe.');
  const remaining = recorded - assigned;
  const deposit = evidence.amountBs / 100;
  const entry: CasheaAbono = {
    id: 'cuota-' + mov.id, movimiento_bancario_id: mov.id, pago_cashea_id: payment.id, verificado_por: actor,
    verificado_en: new Date().toISOString(), fecha: evidence.date, referencia: mov.referencia,
    factura: detail.factura, cuota: detail.cuota, orden: detail.orden,
    monto_usd: assigned / 100, monto_aplicado_usd: assigned / 100, monto_ves: deposit, tasa_cambio: detail.rate,
    metodo_pago: detail.metodo, cuenta: detail.cuenta, sucursal: detail.sucursal,
  };
  const updatedPayments = remaining ? payments : payments.map(p => p.id === payment.id ? {
    ...p, estado_liquidacion: 'conciliado_en_banco', fecha_conciliacion: evidence.date,
    referencia_bancaria: mov.referencia, cuenta_banco_liquidacion: mov.banco,
  } : p);
  return { entry, history: [...history, entry], payments: updatedPayments, previous: recorded / 100,
    remaining: remaining / 100, status: remaining ? 'conciliado_parcial' : 'conciliado_total' };
}

// Caller opens a transaction: all eligibility checks and both updates use its connection.
export async function linkExistingCasheaQuota(query: CasheaQuery, movementId: string, evidence: QuotaEvidence,
  actor: string, expectedRemaining: number | null, today: string, equivalence?: Readonly<{order:string; source:string; target:string}>) {
  if (evidence.date > today) return reject('La fecha del extracto no puede estar en el futuro.');
  const apply = expectedRemaining !== null;
  if (apply) {
    // The transaction is short and scoped to one tenant. Serializes legacy bank/sales
    // writes too, preventing an imported reference or duplicated invoice racing this check.
    await query('LOCK TABLE sales_transactions, bank_reconciliations IN SHARE ROW EXCLUSIVE MODE');
  }
  const moveResult = await query('SELECT id, fecha, banco, tipo, referencia, monto_bs, estado_conciliacion, vinculado_tipo, vinculado_id, notas FROM bank_reconciliations WHERE id = $1', [movementId]);
  const mov = moveResult.rows[0];
  if (!mov) return reject('El movimiento no existe en esta empresa.');
  const detail = casheaDetails(mov.notas);
  if (!detail || !invoiceKey(detail.factura)) return reject('El movimiento no identifica una factura de Cashea.');
  if (equivalence && (equivalence.order !== detail.orden || invoiceKey(equivalence.source) !== invoiceKey(detail.factura)))
    return reject('La equivalencia no corresponde a esta orden.');
  const saleResult = await query(`SELECT id, numero_factura, fecha, estado, pagos, estado_cashea, total_cashea_pendiente_usd, cashea_abonos
    FROM sales_transactions WHERE regexp_replace(upper(numero_factura), '[^A-Z0-9]', '', 'g') = $1 LIMIT 2`, [invoiceKey(equivalence?.target ?? detail.factura)]);
  if (saleResult.rows.length !== 1 || saleResult.rows[0].id !== evidence.saleId)
    return reject('La factura no tiene una coincidencia única. Déjala pendiente y verifica la orden de Cashea.');
  const sale = saleResult.rows[0];
  if (mov.vinculado_tipo === CASHEA_QUOTA_LINK && mov.estado_conciliacion === 'conciliado' && mov.vinculado_id === sale.id) {
    const prior = sale.cashea_abonos?.find((item: CasheaAbono) => item.movimiento_bancario_id === mov.id);
    if (prior && prior.orden === evidence.order && refKey(prior.referencia) === refKey(evidence.reference)
      && prior.fecha === evidence.date && cents(prior.monto_ves) === evidence.amountBs) {
      return { alreadyApplied: true, invoice: sale.numero_factura, assigned: prior.monto_aplicado_usd,
        order: detail.orden, quota: detail.cuota, previous: null, remaining: Number(sale.total_cashea_pendiente_usd), status: sale.estado_cashea };
    }
    return reject('Ese movimiento ya está vinculado.');
  }
  const duplicates = await query(`SELECT id FROM bank_reconciliations
    WHERE id <> $1 AND upper(trim(referencia)) = $2 AND tipo = 'credito_ingreso' LIMIT 1`, [mov.id, refKey(mov.referencia)]);
  if (duplicates.rows.length) return reject('La referencia aparece en otro ingreso. Revisa el posible duplicado.');
  const used = await query(`SELECT s.id FROM sales_transactions s
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.cashea_abonos)='array' THEN s.cashea_abonos ELSE '[]'::jsonb END) a
    WHERE upper(trim(a->>'referencia')) = $1 OR a->>'movimiento_bancario_id' = $2
      OR (a->>'orden' = $3 AND s.id <> $4) LIMIT 1`, [refKey(mov.referencia), mov.id, detail.orden, sale.id]);
  if (used.rows.length) return reject('La referencia o la orden ya se aplicó a otra operación.');
  const plan = planCasheaQuota(mov, sale, evidence, actor, equivalence);
  if (apply) {
    if (expectedRemaining !== cents(plan.previous)) return reject('El saldo cambió. Revisa la vista previa otra vez.');
    const updated = await query(`UPDATE sales_transactions SET pagos=$2::jsonb, cashea_abonos=$3::jsonb,
      total_cashea_pendiente_usd=$4, estado_cashea=$5 WHERE id=$1 RETURNING id`,
    [sale.id, JSON.stringify(plan.payments), JSON.stringify(plan.history), plan.remaining, plan.status]);
    const linked = await query(`UPDATE bank_reconciliations SET estado_conciliacion='conciliado', vinculado_tipo=$2,
      vinculado_id=$3, updated_at=NOW() WHERE id=$1 AND estado_conciliacion='pendiente' AND nullif(vinculado_id,'') IS NULL RETURNING id`,
    [mov.id, CASHEA_QUOTA_LINK, sale.id]);
    if (!updated.rows.length || !linked.rows.length) return reject('El movimiento o la venta cambió. No se aplicó nada.');
  }
  return { alreadyApplied: false, invoice: sale.numero_factura, assigned: plan.entry.monto_aplicado_usd,
    order: detail.orden, quota: detail.cuota, previous: plan.previous, remaining: plan.remaining, status: plan.status };
}

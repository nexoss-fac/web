import { normalizePointOfSaleReference } from '../../src/domain/pointOfSaleReference.ts';
export function parseCashToPosCorrection(body: any) {
  const reference = normalizePointOfSaleReference(body?.reference);
  const paymentId = typeof body?.paymentId === 'string' ? body.paymentId.trim() : '';
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  const amountBs = body?.amountBs;
  if (!reference || !paymentId || paymentId.length > 100 || reason.length < 8 || reason.length > 500
    || typeof amountBs !== 'number' || !Number.isFinite(amountBs) || amountBs <= 0
    || amountBs > 999999999999 || Math.abs(amountBs * 100 - Math.round(amountBs * 100)) > 0.0001) return null;
  return { reference, paymentId, reason, amountBs };
}

/** Only the same-day, unclosed, unlinked, single full cash USD payment is eligible.
 *  The authoritative invoice and workspace cache/accounts change together.
 *  A separate audit row preserves the payment as originally recorded. */
export const CASH_TO_POS_AUDIT_SCHEMA = `
CREATE TABLE IF NOT EXISTS nexoss_cash_to_pos_corrections (
 sale_id text NOT NULL, payment_id text NOT NULL,
 invoice text NOT NULL, actor_uid text NOT NULL, reason text NOT NULL,
 before_payment jsonb NOT NULL, after_payment jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(sale_id,payment_id)
)`;

export const CASH_TO_POS_CORRECTION = `
WITH eligible AS (
 SELECT s.id,s.numero_factura,s.pagos->0 AS before_payment,
   ((s.pagos->0) - 'referencia' - 'referencia_pos') ||
   jsonb_build_object('cuenta','Punto de Venta','moneda','Bs','monto',$4::numeric,
     'tasa',round(s.total_bs/s.total_usd,6),'referencia_pos',$3::text) AS after_payment
 FROM sales_transactions s
 WHERE s.id=$1 AND s.estado='completada' AND s.condicion_pago='contado'
   AND (s.fecha AT TIME ZONE 'America/Caracas')::date=(now() AT TIME ZONE 'America/Caracas')::date
   AND jsonb_typeof(s.pagos)='array' AND jsonb_array_length(s.pagos)=1
   AND s.pagos->0->>'id'=$2 AND s.pagos->0->>'cuenta'='Efectivo USD'
   AND s.pagos->0->>'moneda'='USD' AND s.pagos->0->>'estado_liquidacion'='liquidado_inmediato'
   AND NOT (s.pagos->0 ?| array['referencia_bancaria','fecha_conciliacion','banco_acreditado'])
   AND s.total_usd>0 AND s.total_bs>0 AND abs(s.total_bs-$4::numeric)<=0.01
   AND (s.pagos->0->>'monto')::numeric=s.total_usd
   AND (s.pagos->0->>'monto_equivalente_usd')::numeric=s.total_usd
   AND NOT EXISTS (SELECT 1 FROM cash_closures c WHERE left(c.fecha,10)=((s.fecha AT TIME ZONE 'America/Caracas')::date)::text AND c.estado='cerrado')
   AND NOT EXISTS (SELECT 1 FROM bank_reconciliations b WHERE b.vinculado_id=s.id OR b.vinculado_id=s.numero_factura)
   AND NOT EXISTS (SELECT 1 FROM accounting_entries a WHERE a.origen_id=s.id OR a.documento=s.numero_factura)
   AND NOT EXISTS (SELECT 1 FROM sales_transactions o CROSS JOIN LATERAL jsonb_array_elements(o.pagos) p
      WHERE o.id<>s.id AND o.estado='completada' AND (o.fecha AT TIME ZONE 'America/Caracas')::date=(s.fecha AT TIME ZONE 'America/Caracas')::date AND p->>'referencia_pos'=$3)
   AND NOT EXISTS (SELECT 1 FROM nexoss_cash_to_pos_corrections a WHERE a.sale_id=s.id AND a.payment_id=$2)
), snapshot AS (
 SELECT e.* FROM nexoss_workspace_state w CROSS JOIN eligible e
 WHERE w.id='current'
   AND (SELECT count(*) FROM jsonb_array_elements(w.state->'sales') s WHERE s->>'id'=e.id AND s->'pagos'=jsonb_build_array(e.before_payment))=1
   AND (SELECT count(*) FROM jsonb_array_elements(w.state->'accounts') a WHERE a->>'nombre'='Efectivo USD' AND a->>'moneda'='USD' AND (a->>'saldo')::numeric >= (e.before_payment->>'monto')::numeric)=1
   AND (SELECT count(*) FROM jsonb_array_elements(w.state->'accounts') a WHERE a->>'nombre'='Punto de Venta' AND a->>'moneda'='Bs')=1
), synced AS (
 UPDATE nexoss_workspace_state w SET updated_at=now(),
 state=jsonb_set(jsonb_set(w.state,'{sales}',(SELECT jsonb_agg(CASE WHEN x->>'id'=s.id THEN jsonb_set(x,'{pagos}',jsonb_build_array(s.after_payment)) ELSE x END ORDER BY ord) FROM jsonb_array_elements(w.state->'sales') WITH ORDINALITY AS z(x,ord))),
 '{accounts}',(SELECT jsonb_agg(CASE WHEN x->>'nombre'='Efectivo USD' AND x->>'moneda'='USD' THEN jsonb_set(x,'{saldo}',to_jsonb(round((x->>'saldo')::numeric-(s.before_payment->>'monto')::numeric,2))) WHEN x->>'nombre'='Punto de Venta' AND x->>'moneda'='Bs' THEN jsonb_set(x,'{saldo}',to_jsonb(round((x->>'saldo')::numeric+$4::numeric,2))) ELSE x END ORDER BY ord) FROM jsonb_array_elements(w.state->'accounts') WITH ORDINALITY AS z(x,ord)))
 FROM snapshot s WHERE w.id='current' RETURNING s.id,s.numero_factura,s.before_payment,s.after_payment
), corrected AS (
 UPDATE sales_transactions s SET pagos=jsonb_build_array(c.after_payment) FROM synced c WHERE s.id=c.id
 RETURNING s.id,c.numero_factura,c.before_payment,c.after_payment
)
INSERT INTO nexoss_cash_to_pos_corrections(sale_id,payment_id,invoice,actor_uid,reason,before_payment,after_payment)
 SELECT id,$2,numero_factura,$5,$6,before_payment,after_payment FROM corrected
 RETURNING invoice,after_payment
`;

export { parsePaymentCorrection } from '../../src/domain/paymentCorrection.ts';
export { CASH_TO_POS_AUDIT_SCHEMA as PAYMENT_CORRECTION_AUDIT_SCHEMA } from './cashToPosCorrection.ts';

// Changes only the selected immediate payment. Financing, verified BDV payments,
// closed/posted/reconciled sales, and stale workspace snapshots are not editable.
export const PAYMENT_METHOD_CORRECTION = `
WITH candidate AS (
 SELECT s.id,s.numero_factura,s.pagos AS before_payments,p.value AS before_payment,
   (p.ord-1)::text AS payment_index, s.total_bs/s.total_usd AS rate
 FROM sales_transactions s CROSS JOIN LATERAL jsonb_array_elements(s.pagos) WITH ORDINALITY p(value,ord)
 WHERE s.id=$1 AND s.estado='completada'
 AND (s.fecha AT TIME ZONE 'America/Caracas')::date=(now() AT TIME ZONE 'America/Caracas')::date
 AND s.total_usd>0 AND s.total_bs>0 AND p.value->>'id'=$2 AND $2 NOT LIKE 'pay-bdv-%'
 AND p.value->>'cuenta'=$3 AND p.value->>'moneda'=$4
 AND p.value->>'estado_liquidacion'='liquidado_inmediato'
 AND NOT (p.value ?| array['referencia_bancaria','fecha_conciliacion','banco_acreditado','cuenta_banco_liquidacion','numero_cuotas','bdvApprovalCode'])
 AND (p.value->>'monto')::numeric>0 AND (p.value->>'monto_equivalente_usd')::numeric>0
 AND (SELECT count(*) FROM jsonb_array_elements(s.pagos) z WHERE z->>'id'=$2)=1
 AND abs((p.value->>'monto')::numeric - round((p.value->>'monto_equivalente_usd')::numeric * CASE WHEN $4='Bs' THEN s.total_bs/s.total_usd ELSE 1 END,2))<=0.01
 AND abs($7::numeric - round((p.value->>'monto_equivalente_usd')::numeric * CASE WHEN $6='Bs' THEN s.total_bs/s.total_usd ELSE 1 END,2))<=0.01
 AND NOT EXISTS (SELECT 1 FROM cash_closures c WHERE left(c.fecha,10)=((s.fecha AT TIME ZONE 'America/Caracas')::date)::text AND c.estado='cerrado')
 AND NOT EXISTS (SELECT 1 FROM bank_reconciliations b WHERE b.vinculado_id=s.id OR b.vinculado_id=s.numero_factura OR b.vinculado_id=$2)
 AND NOT EXISTS (SELECT 1 FROM accounting_entries a WHERE a.origen_id=s.id OR a.documento=s.numero_factura)
 AND NOT EXISTS (SELECT 1 FROM nexoss_cash_to_pos_corrections a WHERE a.sale_id=s.id AND a.payment_id=$2)
 AND NOT EXISTS (SELECT 1 FROM sales_transactions o CROSS JOIN LATERAL jsonb_array_elements(o.pagos) q
      WHERE o.estado='completada' AND NOT(o.id=s.id AND q->>'id'=$2)
      AND (o.fecha AT TIME ZONE 'America/Caracas')::date=(s.fecha AT TIME ZONE 'America/Caracas')::date
      AND $8<>'' AND q->>'cuenta'=$5 AND ($5<>'Transferencia bancaria' OR lower(q->>'banco_receptor')=lower($9))
      AND upper(regexp_replace(COALESCE(q->>'referencia_pos',q->>'referencia',''),'[[:space:]]','','g'))=upper(regexp_replace($8,'[[:space:]]','','g')))
), eligible AS (
 SELECT c.*, ((c.before_payment - 'referencia' - 'referencia_pos' - 'banco_receptor') ||
    jsonb_build_object('cuenta',$5::text,'moneda',$6::text,'monto',$7::numeric,'tasa',CASE WHEN $6='Bs' THEN round(c.rate,6) ELSE 1 END) ||
    CASE WHEN $5='Punto de Venta' THEN jsonb_build_object('referencia_pos',$8::text)
         WHEN $5='Transferencia bancaria' THEN jsonb_build_object('referencia',$8::text,'banco_receptor',$9::text)
         WHEN $8<>'' THEN jsonb_build_object('referencia',$8::text) ELSE '{}'::jsonb END) AS after_payment
 FROM candidate c
), snapshot AS (
 SELECT e.*,jsonb_set(e.before_payments,ARRAY[e.payment_index],e.after_payment) AS after_payments
 FROM nexoss_workspace_state w CROSS JOIN eligible e
 WHERE w.id='current'
 AND (SELECT count(*) FROM jsonb_array_elements(w.state->'sales') s WHERE s->>'id'=e.id AND s->'pagos'=e.before_payments)=1
 AND ($3='Transferencia bancaria' OR (SELECT count(*) FROM jsonb_array_elements(w.state->'accounts') a WHERE a->>'nombre'=$3 AND a->>'moneda'=$4)=1
   AND (SELECT count(*) FROM jsonb_array_elements(w.state->'accounts') a WHERE a->>'nombre'=$3 AND a->>'moneda'=$4 AND (a->>'saldo')::numeric >= (e.before_payment->>'monto')::numeric)=1)
 AND ($5='Transferencia bancaria' OR (SELECT count(*) FROM jsonb_array_elements(w.state->'accounts') a WHERE a->>'nombre'=$5 AND a->>'moneda'=$6 AND a->>'saldo' IS NOT NULL)=1)
), synced AS (
 UPDATE nexoss_workspace_state w SET updated_at=now(),
 state=jsonb_set(jsonb_set(w.state,'{sales}',(SELECT jsonb_agg(CASE WHEN x->>'id'=s.id THEN jsonb_set(x,'{pagos}',s.after_payments) ELSE x END ORDER BY ord) FROM jsonb_array_elements(w.state->'sales') WITH ORDINALITY AS z(x,ord))),
 '{accounts}',(SELECT jsonb_agg(CASE WHEN $3<>'Transferencia bancaria' AND x->>'nombre'=$3 AND x->>'moneda'=$4 THEN jsonb_set(x,'{saldo}',to_jsonb(round((x->>'saldo')::numeric-(s.before_payment->>'monto')::numeric,2)))
 WHEN $5<>'Transferencia bancaria' AND x->>'nombre'=$5 AND x->>'moneda'=$6 THEN jsonb_set(x,'{saldo}',to_jsonb(round((x->>'saldo')::numeric+$7::numeric,2))) ELSE x END ORDER BY ord) FROM jsonb_array_elements(w.state->'accounts') WITH ORDINALITY AS z(x,ord)))
 FROM snapshot s WHERE w.id='current' RETURNING s.id,s.numero_factura,s.before_payment,s.after_payment,s.after_payments
), corrected AS (
 UPDATE sales_transactions s SET pagos=c.after_payments FROM synced c WHERE s.id=c.id
 RETURNING s.id,c.numero_factura,c.before_payment,c.after_payment
)
INSERT INTO nexoss_cash_to_pos_corrections(sale_id,payment_id,invoice,actor_uid,reason,before_payment,after_payment)
 SELECT id,$2,numero_factura,$10,$11,before_payment,after_payment FROM corrected
 RETURNING invoice,after_payment
`;

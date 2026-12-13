import { casheaDetails, cents, invoiceKey } from '../../src/domain/casheaExistingMovement.ts';
import { CasheaReviewRequired, parseQuotaEvidence, planCasheaQuota, linkExistingCasheaQuota, type CasheaQuery } from './casheaQuotaLink.ts';

export function readTemporaryPreviewConfig(value: string | undefined, now = Date.now()) {
  try {
    const c = JSON.parse(value || 'null');
    if (!c || typeof c.order !== 'string' || !/^\d{6,15}$/.test(c.order)
      || typeof c.source !== 'string' || typeof c.target !== 'string' || !invoiceKey(c.source) || !invoiceKey(c.target)
      || invoiceKey(c.source) === invoiceKey(c.target) || c.source.length > 30 || c.target.length > 30
      || !Number.isFinite(Date.parse(c.until)) || Date.parse(c.until) <= now || Date.parse(c.until) > now + 86_400_000
      || cents(c.invoiceTotal) === null || cents(c.instalment) === null || cents(c.instalment)! <= 0
      || !Array.isArray(c.quota) || c.quota.length !== 3) return null;
    const quota = c.quota.map((q: any, i: number) => {
      const e = parseQuotaEvidence({saleId:'preview', order:c.order, reference:q.reference, date:q.date, amountBs:q.amountBs});
      return e && e.amountBs > 0 ? { ...e, quota:String(i + 1), rawAmount:q.amountBs } : null;
    });
    if (quota.some((q:any) => !q) || new Set(quota.map((q:any) => q.reference)).size !== 3
      || quota.some((q:any, i:number) => i && q.date < quota[i - 1].date)) return null;
    return { order:c.order as string, source:c.source as string, target:c.target as string, invoiceTotal:cents(c.invoiceTotal)!,
      instalment:cents(c.instalment)!, quota:quota as Array<NonNullable<ReturnType<typeof parseQuotaEvidence>> & {quota:string}> };
  } catch { return null; }
}
type Config = NonNullable<ReturnType<typeof readTemporaryPreviewConfig>>;
function stop(message: string): never { throw new CasheaReviewRequired(message); }

export async function previewTemporaryCasheaOrder(query: CasheaQuery, id: string, config: Config, actor: string, today: string, availableOnly: boolean) {
  const chosen=(await query(`SELECT referencia, notas FROM bank_reconciliations
    WHERE id=$1 AND estado_conciliacion='pendiente' AND tipo='credito_ingreso'`,[id])).rows[0];
  const detail=casheaDetails(chosen?.notas);
  if (!detail || detail.orden!==config.order || invoiceKey(detail.factura)!==invoiceKey(config.source)
    || !config.quota.some(q=>q.reference===chosen.referencia && q.quota===detail.cuota)) return null;
  if (availableOnly) return {available:true};
  const found=await query(`SELECT id, numero_factura, fecha, estado, total_usd, pagos, estado_cashea, total_cashea_pendiente_usd, cashea_abonos
    FROM sales_transactions WHERE regexp_replace(upper(numero_factura),'[^A-Z0-9]','','g')=$1 LIMIT 2`,[invoiceKey(config.target)]);
  let sale=found.rows[0];
  if (found.rows.length!==1 || sale.estado!=='completada' || cents(sale.total_usd)!==config.invoiceTotal
    || cents(sale.total_cashea_pendiente_usd)!==3*config.instalment || !Array.isArray(sale.cashea_abonos) || sale.cashea_abonos.length)
    return stop('La factura vigente o su saldo inicial no coincide con la corrección puntual.');
  const balances=[3*config.instalment/100];
  for (const [i,q] of config.quota.entries()) {
    if (q.date>today) return stop('La fecha de un depósito es futura.');
    const matches=await query(`SELECT id, fecha, banco, tipo, referencia, monto_bs, estado_conciliacion, vinculado_tipo, vinculado_id, notas
      FROM bank_reconciliations WHERE upper(trim(referencia))=$1 AND tipo='credito_ingreso' LIMIT 2`,[q.reference.toUpperCase()]);
    const m=matches.rows[0], d=casheaDetails(m?.notas);
    if (matches.rows.length!==1 || d?.cuota!==q.quota || d.assignedCents!==config.instalment)
      return stop('La referencia no es única o no coincide con la cuota verificada.');
    const used=await query(`SELECT 1 FROM sales_transactions s
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.cashea_abonos)='array' THEN s.cashea_abonos ELSE '[]'::jsonb END) a
      WHERE upper(trim(a->>'referencia'))=$1 OR a->>'movimiento_bancario_id'=$2
      OR (a->>'orden'=$3 AND s.id<>$4) LIMIT 1`,[q.reference.toUpperCase(),m.id,config.order,sale.id]);
    if (used.rows.length) return stop('La referencia o la orden ya se aplicó a otra operación.');
    const plan=planCasheaQuota(m,sale,{ ...q, saleId:sale.id },actor,config);
    if (plan.remaining!==(2-i)*config.instalment/100) return stop('La proyección del saldo no coincide.');
    balances.push(plan.remaining);
    sale={ ...sale, pagos:plan.payments, cashea_abonos:plan.history, total_cashea_pendiente_usd:plan.remaining, estado_cashea:plan.status };
  }
  return { available:true, readOnly:true, order:config.order, source:config.source, target:config.target, balances };
}

// Caller must commit or roll back the whole operation in a SINGLE write transaction.
export async function applyTemporaryCasheaOrder(query: CasheaQuery, id: string, config: Config, actor: string, today: string) {
  await query('LOCK TABLE sales_transactions, bank_reconciliations IN SHARE ROW EXCLUSIVE MODE');
  const preview=await previewTemporaryCasheaOrder(query,id,config,actor,today,false);
  if (!preview || !('balances' in preview)) return stop('Ya no hay una vista previa válida. No se aplicó nada.');
  const sale=(await query("SELECT id, numero_factura, fecha FROM sales_transactions WHERE regexp_replace(upper(numero_factura),'[^A-Z0-9]','','g')=$1 LIMIT 2",[invoiceKey(config.target)])).rows;
  if(sale.length!==1) return stop('La factura ya no es única.');
  for (const [i,q] of config.quota.entries()) {
    const rows=(await query("SELECT id FROM bank_reconciliations WHERE upper(trim(referencia))=$1 AND tipo='credito_ingreso' LIMIT 2",[q.reference.toUpperCase()])).rows;
    if(rows.length!==1) return stop('La referencia dejó de ser única.');
    const result=await linkExistingCasheaQuota(query,rows[0].id,{...q,saleId:sale[0].id},actor,(3-i)*config.instalment,today,config);
    if(result.alreadyApplied || result.remaining!==preview.balances![i+1]) return stop('El resultado no coincide con la vista previa.');
  }
  return {order:config.order,target:config.target,balances:preview.balances,applied:true,quotaCount:config.quota.length};
}

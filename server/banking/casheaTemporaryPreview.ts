import { createHash } from 'node:crypto';
import { casheaDetails, cents, invoiceKey } from '../../src/domain/casheaExistingMovement.ts';
import { CasheaReviewRequired, parseQuotaEvidence, planCasheaQuota, linkExistingCasheaQuota, type CasheaQuery } from './casheaQuotaLink.ts';

type Quota = NonNullable<ReturnType<typeof parseQuotaEvidence>> & {quota:string; assigned:number};
type Config = {order:string;source:string;target:string;invoiceTotal:number;opening:number;quota:Quota[];
  saleDate?:string; companyId?:string; sourceAudit?:{ earlierDay: string | null; buyerHash: string }};
const saleDay = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? '')).slice(0,10);

export function readTemporaryPreviewConfig(value: string | undefined, now = Date.now()): Config | null {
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
      return e && e.amountBs > 0 ? { ...e, quota:String(i + 1), assigned:cents(c.instalment)! } : null;
    });
    if (quota.some((q:any) => !q) || new Set(quota.map((q:any) => q.reference)).size !== 3
      || quota.some((q:any, i:number) => i && q.date < quota[i - 1].date)) return null;
    return { order:c.order as string, source:c.source as string, target:c.target as string, invoiceTotal:cents(c.invoiceTotal)!,
      opening:3*cents(c.instalment)!, quota:quota as Quota[] };
  } catch { return null; }
}
// Separate, expiring, private allowlist for this one batch. No configuration is published in source.
export function readTemporaryBatchConfig(value: string | undefined, now=Date.now()): Config[] {
  try {
    const b = JSON.parse(value || 'null');
    const expiry = Date.parse(b?.until);
    const audit = b?.kind === 'historical-pair';
    if (b?.kind !== undefined && !audit) return [];
    const expectedOrders = audit ? 2 : 5;
    const expectedRefs = audit ? 2 : 7;
    if (!Number.isFinite(expiry) || expiry <= now || expiry > now+86_400_000
      || typeof b.companyId !== 'string' || !/^[a-f0-9-]{36}$/.test(b.companyId)
      || !Array.isArray(b.orders) || b.orders.length !== expectedOrders) return [];
    const result:Config[] = [];
    for (const c of b.orders) {
      if (!c || typeof c.order !== 'string' || !/^\d{6,15}$/.test(c.order)
        || !invoiceKey(c.source) || !invoiceKey(c.target) || c.source.length>30 || c.target.length>30
        || invoiceKey(c.source)===invoiceKey(c.target)
        || typeof c.saleDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c.saleDate)
        || !Array.isArray(c.quota) || !c.quota.length || c.quota.length>(audit ? 1 : 2)) return [];
      const invoiceTotal=cents(c.invoiceTotal), opening=cents(c.opening);
      if (!invoiceTotal || !opening || opening>invoiceTotal) return [];
      const earlierDay = c.earlierDay;
      if (audit && ((earlierDay !== null && (typeof earlierDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(earlierDay) || earlierDay>=c.saleDate))
        || typeof c.buyerHash !== 'string' || !/^[a-f0-9]{64}$/.test(c.buyerHash))) return [];
      const quota:Quota[]=[];
      const numbers=new Set<string>();
      for (const q of c.quota) {
        const e=parseQuotaEvidence({saleId:'preview',order:c.order,reference:q?.reference,date:q?.date,amountBs:q?.amountBs});
        const assigned=cents(q?.assignedUsd);
        if (!e || !assigned || e.date<c.saleDate || typeof q.quota!=='string' || !/^[1-9]\d*(?:,[1-9]\d*)*$/.test(q.quota)) return [];
        for (const num of q.quota.split(',')) {
          if(numbers.has(num)) return [];
          numbers.add(num);
        }
        quota.push({...e,quota:q.quota,assigned});
      }
      if(quota.reduce((a,q)=>a+q.assigned,0)>opening || quota.some((q,i)=>i>0 && q.date<quota[i-1].date)) return [];
      result.push({order:c.order,source:c.source,target:c.target,invoiceTotal,opening,saleDate:c.saleDate,companyId:b.companyId,quota, ...(audit ? {sourceAudit:{earlierDay,buyerHash:c.buyerHash}} : {})});
    }
    const allRef=result.flatMap(c=>c.quota.map(q=>q.reference.toUpperCase()));
    if (allRef.length!==expectedRefs || new Set(allRef).size!==expectedRefs || result.flatMap(c=>c.quota).reduce((a,q)=>a+q.assigned,0)!==cents(b.expectedTotalUsd)
      || new Set(result.map(c=>c.order)).size!==expectedOrders || new Set(result.flatMap(c=>[invoiceKey(c.source),invoiceKey(c.target)])).size!==2*expectedOrders) return [];
    return result;
  } catch {return [];}
}

function stop(message: string): never { throw new CasheaReviewRequired(message); }

export async function previewTemporaryCasheaOrder(query: CasheaQuery, id: string, config: Config, actor: string, today: string, availableOnly: boolean) {
  const chosen=(await query(`SELECT referencia, notas FROM bank_reconciliations
    WHERE id=$1 AND estado_conciliacion='pendiente' AND tipo='credito_ingreso'`,[id])).rows[0];
  const detail=casheaDetails(chosen?.notas);
  if (!detail || detail.orden!==config.order || invoiceKey(detail.factura)!==invoiceKey(config.source)
    || !config.quota.some(q=>q.reference===chosen.referencia && q.quota===detail.cuota.replace(/\s+/g,''))) return null;
  if (availableOnly) return {available:true};
  const found=await query(`SELECT id, numero_factura, fecha, estado, total_usd, pagos, estado_cashea, total_cashea_pendiente_usd, cashea_abonos, cliente_nombre, cliente_apellido
    FROM sales_transactions WHERE regexp_replace(upper(numero_factura),'[^A-Z0-9]','','g')=$1 LIMIT 2`,[invoiceKey(config.target)]);
  let sale=found.rows[0];
  if (config.saleDate) {
    if (saleDay(sale?.fecha)!==config.saleDate)
      return stop('Cambió la fecha de la factura. No se aplicó nada.');
    if (config.sourceAudit) {
      const key = [sale.cliente_nombre,sale.cliente_apellido].filter(Boolean).join(' ')
        .normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().match(/[a-z0-9]+/g)?.join(' ') ?? '';
      if (createHash('sha256').update(key).digest('hex') !== config.sourceAudit.buyerHash)
        return stop('El cliente de la factura vigente cambió. No se aplicó nada.');
      const originals = (await query("SELECT fecha, estado, total_usd FROM sales_transactions WHERE regexp_replace(upper(numero_factura),'[^A-Z0-9]','','g')=$1 LIMIT 3",[invoiceKey(config.source)])).rows;
      const retired = originals.filter(r=>r.estado==='anulada' && saleDay(r.fecha)===config.saleDate && cents(r.total_usd)===config.invoiceTotal);
      const earlierDay = config.sourceAudit.earlierDay;
      const earlier = originals.filter(r=>r.estado==='completada' && saleDay(r.fecha)===earlierDay && cents(r.total_usd)===config.invoiceTotal);
      if (retired.length!==1 || (earlierDay ? originals.length!==2 || earlier.length!==1 : originals.length!==1))
        return stop('Cambió el historial de facturas anteriores. No se aplicó nada.');
    } else {
      const competing = await query(`SELECT id FROM sales_transactions
        WHERE regexp_replace(upper(numero_factura),'[^A-Z0-9]','','g')=$1
        AND estado IS DISTINCT FROM 'anulada' LIMIT 1`,[invoiceKey(config.source)]);
      if (competing.rows.length) return stop('Hay una factura competidora. No se aplicó nada.');
    }
  }
  if (found.rows.length!==1 || sale.estado!=='completada' || cents(sale.total_usd)!==config.invoiceTotal
    || cents(sale.total_cashea_pendiente_usd)!==config.opening || !Array.isArray(sale.cashea_abonos) || sale.cashea_abonos.length)
    return stop('La factura vigente o su saldo inicial no coincide con la corrección puntual.');
  const balances=[config.opening/100];
  let expected=config.opening;
  for (const q of config.quota) {
    if (q.date>today) return stop('La fecha de un depósito es futura.');
    const matches=await query(`SELECT id, fecha, banco, tipo, referencia, monto_bs, estado_conciliacion, vinculado_tipo, vinculado_id, notas
      FROM bank_reconciliations WHERE upper(trim(referencia))=$1 AND tipo='credito_ingreso' LIMIT 2`,[q.reference.toUpperCase()]);
    const m=matches.rows[0], d=casheaDetails(m?.notas);
    if (matches.rows.length!==1 || d?.cuota.replace(/\s+/g,'')!==q.quota || d.assignedCents!==q.assigned)
      return stop('La referencia no es única o no coincide con la cuota verificada.');
    const used=await query(`SELECT 1 FROM sales_transactions s
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.cashea_abonos)='array' THEN s.cashea_abonos ELSE '[]'::jsonb END) a
      WHERE upper(trim(a->>'referencia'))=$1 OR a->>'movimiento_bancario_id'=$2
      OR (a->>'orden'=$3 AND s.id<>$4) LIMIT 1`,[q.reference.toUpperCase(),m.id,config.order,sale.id]);
    if (used.rows.length) return stop('La referencia o la orden ya se aplicó a otra operación.');
    const plan=planCasheaQuota(m,sale,{ ...q, saleId:sale.id },actor,config);
    expected-=q.assigned;
    if (plan.remaining!==expected/100) return stop('La proyección del saldo no coincide.');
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
    const result=await linkExistingCasheaQuota(query,rows[0].id,{...q,saleId:sale[0].id},actor,cents(preview.balances![i])!,today,config);
    if(result.alreadyApplied || result.remaining!==preview.balances![i+1]) return stop('El resultado no coincide con la vista previa.');
  }
  return {order:config.order,target:config.target,balances:preview.balances,applied:true,quotaCount:config.quota.length};
}

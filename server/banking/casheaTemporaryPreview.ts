import { createHash } from 'node:crypto';
import { CASHEA_QUOTA_LINK, casheaDetails, cents, invoiceKey, isCasheaPayment } from '../../src/domain/casheaExistingMovement.ts';
import { CasheaReviewRequired, parseQuotaEvidence, planCasheaQuota, linkExistingCasheaQuota, type CasheaQuery } from './casheaQuotaLink.ts';

type Quota = NonNullable<ReturnType<typeof parseQuotaEvidence>> & {quota:string; assigned:number};
type Restore = {order:string;buyerHash:string;before:number;quota:Quota[]};
type Config = {order:string;source:string;target:string;invoiceTotal:number;opening:number;quota:Quota[];
  saleDate?:string; companyId?:string; sourceAudit?:{ earlierDay: string | null; buyerHash: string }; restore?:Restore};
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
    const repair = b?.kind === 'replace-mismatch';
    if (b?.kind !== undefined && !audit && !repair) return [];
    const expectedOrders = repair ? 1 : audit ? 2 : 5;
    const expectedRefs = repair || audit ? 2 : 7;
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
      let restore:Restore|undefined;
      if (repair) {
        const r=c.restore;
        const before=cents(r?.before);
        if (!r || typeof r.order!=='string' || !/^\d{6,15}$/.test(r.order) || r.order===c.order
          || typeof r.buyerHash!=='string' || !/^[a-f0-9]{64}$/.test(r.buyerHash)
          || !before || before>=opening || !Array.isArray(r.quota) || r.quota.length!==3 || quota.length!==2) return [];
        const old:Quota[]=[];
        for (const [i,q] of r.quota.entries()) {
          const e=parseQuotaEvidence({saleId:'review',order:r.order,reference:q?.reference,date:q?.date,amountBs:q?.amountBs});
          const assigned=cents(q?.assignedUsd);
          if (!e || !assigned || q.quota!==String(i+1) || e.date<c.saleDate) return [];
          old.push({...e,quota:q.quota,assigned});
        }
        if (before+old.reduce((a,q)=>a+q.assigned,0)!==opening
          || new Set([...old,...quota].map(q=>q.reference.toUpperCase())).size!==5
          || quota.some((q,i)=>q.quota!==String(i+1))) return [];
        restore={order:r.order,buyerHash:r.buyerHash,before,quota:old};
      }
      result.push({order:c.order,source:c.source,target:c.target,invoiceTotal,opening,saleDate:c.saleDate,companyId:b.companyId,quota, ...(restore ? {restore} : {}), ...(audit ? {sourceAudit:{earlierDay,buyerHash:c.buyerHash}} : {})});
    }
    const allRef=result.flatMap(c=>c.quota.map(q=>q.reference.toUpperCase()));
    if (allRef.length!==expectedRefs || new Set(allRef).size!==expectedRefs || result.flatMap(c=>c.quota).reduce((a,q)=>a+q.assigned,0)!==cents(b.expectedTotalUsd)
      || new Set(result.map(c=>c.order)).size!==expectedOrders || new Set(result.flatMap(c=>[invoiceKey(c.source),invoiceKey(c.target)])).size!==2*expectedOrders) return [];
    return result;
  } catch {return [];}
}

function stop(message: string): never { throw new CasheaReviewRequired(message); }

// Verify every original movement and ledger entry before reversing any binding.
async function prepareHistoricalReplacement(query:CasheaQuery,sale:Record<string,any>,config:Config,today:string) {
  const r=config.restore!;
  const client = [sale.cliente_nombre,sale.cliente_apellido].filter(Boolean).join(' ')
    .normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().match(/[a-z0-9]+/g)?.join(' ') ?? '';
  const payments = Array.isArray(sale.pagos) ? sale.pagos.filter((x:any)=>isCasheaPayment(x?.cuenta)) : [];
  const history=sale.cashea_abonos;
  if (createHash('sha256').update(client).digest('hex')!==r.buyerHash
    || sale.estado_cashea!=='conciliado_parcial' || cents(sale.total_cashea_pendiente_usd)!==r.before
    || payments.length!==1 || !payments[0].id || payments[0].estado_liquidacion==='conciliado_en_banco'
    || cents(payments[0].monto_equivalente_usd)!==config.opening
    || !Array.isArray(history) || history.length!==r.quota.length)
    return stop('El cliente, saldo o historial ya no coincide con la corrección autorizada.');
  const release:{id:string; reference:string}[]=[];
  for (const q of r.quota) {
    const rows=(await query("SELECT id, fecha, referencia, monto_bs, estado_conciliacion, vinculado_tipo, vinculado_id, notas FROM bank_reconciliations WHERE upper(trim(referencia))=$1 AND tipo='credito_ingreso' LIMIT 2",[q.reference.toUpperCase()])).rows;
    const m=rows[0], d=casheaDetails(m?.notas);
    const prior=history.filter((h:any)=>String(h?.referencia||'').trim().toUpperCase()===q.reference.toUpperCase());
    const h=prior[0];
    if (rows.length!==1 || q.date>today || m.estado_conciliacion!=='conciliado' || m.vinculado_id!==sale.id
      || !['venta',CASHEA_QUOTA_LINK].includes(m.vinculado_tipo) || saleDay(m.fecha)!==q.date || cents(m.monto_bs)!==q.amountBs
      || !d || d.orden!==r.order || invoiceKey(d.factura)!==invoiceKey(config.target) || d.cuota!==q.quota
      || saleDay(d.fecha)!==q.date || d.depositCents!==q.amountBs || d.assignedCents!==q.assigned
      || prior.length!==1 || h.orden!==r.order || h.cuota!==q.quota || invoiceKey(h.factura)!==invoiceKey(config.target)
      || saleDay(h.fecha)!==q.date || cents(h.monto_aplicado_usd)!==q.assigned || cents(h.monto_ves)!==q.amountBs
      || (h.movimiento_bancario_id && h.movimiento_bancario_id!==m.id))
      return stop('Una referencia anterior dejó de coincidir. No se cambió ningún registro.');
    release.push({id:m.id,reference:q.reference});
  }
  return { release, sale:{...sale,cashea_abonos:[],total_cashea_pendiente_usd:config.opening/100,estado_cashea:'pendiente_banco'} };
}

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
    || (!config.restore && (cents(sale.total_cashea_pendiente_usd)!==config.opening || !Array.isArray(sale.cashea_abonos) || sale.cashea_abonos.length)))
    return stop('La factura vigente o su saldo inicial no coincide con la corrección puntual.');
  if (config.restore) sale=(await prepareHistoricalReplacement(query,sale,config,today)).sale;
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
  return { available:true, readOnly:true, order:config.order, source:config.source, target:config.target, balances, ...(config.restore ? {previousActual:config.restore.before/100,released:config.restore.quota.length} : {}) };
}

// Caller must commit or roll back the whole operation in a SINGLE write transaction.
export async function applyTemporaryCasheaOrder(query: CasheaQuery, id: string, config: Config, actor: string, today: string) {
  await query('LOCK TABLE sales_transactions, bank_reconciliations IN SHARE ROW EXCLUSIVE MODE');
  const preview=await previewTemporaryCasheaOrder(query,id,config,actor,today,false);
  if (!preview || !('balances' in preview)) return stop('Ya no hay una vista previa válida. No se aplicó nada.');
  const sale=(await query("SELECT id, numero_factura, fecha FROM sales_transactions WHERE regexp_replace(upper(numero_factura),'[^A-Z0-9]','','g')=$1 LIMIT 2",[invoiceKey(config.target)])).rows;
  if(sale.length!==1) return stop('La factura ya no es única.');
  if (config.restore) {
    const rows=(await query("SELECT id, numero_factura, fecha, estado, total_usd, pagos, estado_cashea, total_cashea_pendiente_usd, cashea_abonos, cliente_nombre, cliente_apellido FROM sales_transactions WHERE id=$1",[sale[0].id])).rows;
    if(rows.length!==1) return stop('La factura dejó de estar disponible.');
    const original=rows[0];
    const {release}=await prepareHistoricalReplacement(query,original,config,today);
    for (const item of release) {
      const audit=' | Vínculo histórico revertido; depósito conservado para revisión de su orden. '+JSON.stringify({
        anterior:original.numero_factura, orden:config.restore.order, fecha:new Date().toISOString(), usuario:actor,
      });
      const updated=await query("UPDATE bank_reconciliations SET estado_conciliacion='pendiente', vinculado_tipo='otro', vinculado_id=NULL, notas=notas || $3, updated_at=NOW() WHERE id=$1 AND vinculado_id=$2 AND estado_conciliacion='conciliado' RETURNING id",
        [item.id,original.id,audit]);
      if(updated.rows.length!==1) return stop('No se pudo preservar uno de los depósitos anteriores. No se aplicó nada.');
    }
    const reset=await query("UPDATE sales_transactions SET cashea_abonos='[]'::jsonb, total_cashea_pendiente_usd=$2, estado_cashea='pendiente_banco' WHERE id=$1 AND total_cashea_pendiente_usd=$3 RETURNING id",
      [original.id,config.opening/100,config.restore.before/100]);
    if(reset.rows.length!==1) return stop('Cambió el saldo de la factura. No se aplicó nada.');
  }
  for (const [i,q] of config.quota.entries()) {
    const rows=(await query("SELECT id FROM bank_reconciliations WHERE upper(trim(referencia))=$1 AND tipo='credito_ingreso' LIMIT 2",[q.reference.toUpperCase()])).rows;
    if(rows.length!==1) return stop('La referencia dejó de ser única.');
    const result=await linkExistingCasheaQuota(query,rows[0].id,{...q,saleId:sale[0].id},actor,cents(preview.balances![i])!,today,config);
    if(result.alreadyApplied || result.remaining!==preview.balances![i+1]) return stop('El resultado no coincide con la vista previa.');
  }
  return {order:config.order,target:config.target,balances:preview.balances,applied:true,quotaCount:config.quota.length};
}

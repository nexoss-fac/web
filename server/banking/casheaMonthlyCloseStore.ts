import { createHash, randomUUID } from 'node:crypto';
import type { CasheaQuery } from './casheaQuotaLink.ts';

export const closePeriod = (x: unknown): x is string => typeof x === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(x);
const date = (s: unknown): s is string => typeof s === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s+'T00:00:00Z')) && new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const text=(x:unknown,max:number) => typeof x==='string' && x.trim() && x.trim().length<=max && !/[\u0000-\u001f\u007f]/.test(x) ? x.trim() : '';
const money=(n:unknown) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n)<=1e9 && Math.abs(n*100-Math.round(n*100))<0.0001 ? Math.round(n*100) : null;
const digest=(x:string|Buffer)=>createHash('sha256').update(x).digest('hex');
function parsePdf(pdf64:unknown) {
  if(typeof pdf64!=='string'||pdf64.length>Math.ceil(5_000_000/3)*4||!pdf64.length||!/^[A-Za-z0-9+/]+={0,2}$/.test(pdf64))return null;
  const pdf=Buffer.from(pdf64,'base64');
  return pdf.length>=12&&pdf.length<=5_000_000&&pdf.toString('base64')===pdf64&&/^%PDF-[12]\.\d/.test(pdf.subarray(0,8).toString('ascii'))&&/%%EOF\s*$/.test(pdf.subarray(-2048).toString('latin1'))?pdf:null;
}
export class CloseConflict extends Error {}
export function closeEvidence(input:unknown){
  if(!input||typeof input!=='object')return null;
  const b=input as Record<string,unknown>;
  const {period,depositDate,issueDate,rate}=b;
  const importBnc=b.importBnc===true;
  const movementId=text(b.movementId,64), bank=text(b.bank,100), reference=text(b.reference,60), invoice=text(b.invoice,80), entry=text(b.entry,50);
  const pdfName=text(b.pdfName,140);
  if(!closePeriod(period)||!date(depositDate)||!date(issueDate)||depositDate.slice(0,7)<period||issueDate.slice(0,7)<period
      ||(!movementId&&!importBnc)||(importBnc&&(!!movementId||bank!=='BNC'||!/^\d{5,20}$/.test(reference)))||!bank||!/^[A-Za-z0-9][A-Za-z0-9-]{0,59}$/.test(reference)||/^CASHEA-/i.test(reference)
      ||!/^\d{1,20}$/.test(invoice)||!/^AS-\d{1,15}$/.test(entry)||!pdfName||!pdfName.toLowerCase().endsWith('.pdf')
      ||/[\\/:*?"<>|]/.test(pdfName)||typeof rate!=='number'||!Number.isFinite(rate)||rate<=0||rate>1e7||Math.abs(rate*10000-Math.round(rate*10000))>0.00001)return null;
  const values=[b.receivable,b.serviceNet,b.incidents,b.adjustments,b.settlement].map(money);
  if(values.some(v=>v===null))return null;
  const [receivable,serviceNet,incidents,adjustments,settlement]=values as number[];
  if (receivable<0||serviceNet>0||incidents>0||settlement<=0||receivable+serviceNet+incidents+adjustments!==settlement)return null;
  const expectedCents=Number((BigInt(settlement)*BigInt(Math.round(rate*10000))+5000n)/10000n);
  if(!Number.isSafeInteger(expectedCents)||expectedCents<=0||expectedCents>99999999999999)return null;
  const pdf=parsePdf(b.pdfBase64);
  const receipt=parsePdf(b.receiptBase64);
  const receiptName=text(b.receiptName,140);
  if(!pdf||!receipt||pdf.equals(receipt)||!receiptName||!receiptName.toLowerCase().endsWith('.pdf')||/[\\/:*?"<>|]/.test(receiptName))return null;
  const summary={receivable,serviceNet,incidents,adjustments,settlement,rate,expectedCents,bank,reference,depositDate,invoice,issueDate,entry};
  const hash=digest(JSON.stringify([period,movementId,importBnc,summary,pdfName,digest(pdf),receiptName,digest(receipt)]));
  return {period,movementId,importBnc,summary,pdf,pdfName,hash,receipt,receiptName};
}
export type CloseEvidence=NonNullable<ReturnType<typeof closeEvidence>>;
const projection=`other.period, other.pdf_name, other.receipt_name, other.saved_at, other.snapshot,
 EXISTS(SELECT 1 FROM bank_reconciliations b WHERE b.id=other.bank_movement_id AND b.tipo='credito_ingreso'
   AND b.banco=other.snapshot->>'bank' AND b.referencia=other.snapshot->>'reference'
   AND left(b.fecha,10)=other.snapshot->>'depositDate' AND b.monto_bs*100=(other.snapshot->>'expectedCents')::numeric) AS bank_current,
 EXISTS(SELECT 1 FROM accounting_entries a WHERE a.id=other.accounting_entry_id
   AND a.numero_asiento=other.snapshot->>'entry' AND a.documento=other.snapshot->>'invoice'
   AND (a.fecha AT TIME ZONE 'UTC')::date=(other.snapshot->>'issueDate')::date
   AND regexp_replace(upper(coalesce(a.rif,'')), '[^A-Z0-9]', '', 'g')='J501934070') AS invoice_current`;
export async function getSavedClose(query:CasheaQuery,period:string){
  return (await query('SELECT '+projection+' FROM cashea_monthly_closes other WHERE other.period=$1',[period])).rows[0]??null;
}
export async function recordClose(q:CasheaQuery,v:CloseEvidence,actor:string) {
  const prior=await q('SELECT request_hash FROM cashea_monthly_closes WHERE period=$1',[v.period]);
  if(prior.rows.length){
    if(prior.rows[0].request_hash!==v.hash)throw new CloseConflict('Este mes ya tiene un cierre guardado; no se sobrescribió.');
    return getSavedClose(q,v.period);
  }
  // Lock both selected existing rows during the check/insert. Neither is updated.
  const {bank,reference,depositDate,expectedCents,entry,invoice,issueDate}=v.summary;
  const b=await q(`SELECT id FROM bank_reconciliations WHERE tipo='credito_ingreso' AND banco=$1 AND referencia=$2
    AND left(fecha,10)=$3 AND monto_bs=$4::numeric/100
    AND coalesce(vinculado_tipo,'') NOT IN ('cuota_cashea','venta','gasto')
    AND left(coalesce(notas,''),17)<>'CASHEA_EXCEL_ROW:' LIMIT 2 FOR SHARE`,[bank,reference,depositDate,expectedCents]);
  if(!v.importBnc&&(b.rows.length!==1||b.rows[0].id!==v.movementId))throw new CloseConflict('El depósito debe existir una sola vez en esta empresa y no puede ser una cuota aplicada.');
  const a=await q(`SELECT id FROM accounting_entries WHERE numero_asiento=$1 AND documento=$2
    AND upper(tipo_documento)='FACTURA' AND (fecha AT TIME ZONE 'UTC')::date=$3::date
    AND regexp_replace(upper(coalesce(rif,'')), '[^A-Z0-9]', '', 'g')='J501934070'
    LIMIT 2 FOR SHARE`,[entry,invoice,issueDate]);
  if(a.rows.length!==1)throw new CloseConflict('El asiento y la factura de Grupo Cashea no coinciden con un registro único del Diario.');
  let movementId=v.movementId;
  if(v.importBnc){
    const existing=await q(`SELECT id FROM bank_reconciliations
      WHERE left(fecha,10)=$1 AND (
      (ltrim(trim(referencia),'0')=ltrim($2,'0')) OR
      (tipo='credito_ingreso' AND monto_bs=$3::numeric/100 AND banco~*'(^|[^a-z])bnc([^a-z]|$)|nacional de cr[eé]dito'))
      LIMIT 1`,[depositDate,reference,expectedCents]);
    if(existing.rows.length)throw new CloseConflict('Ya hay un posible movimiento del BNC para este depósito. Revisa y vincula el existente.');
    movementId='cashea-close-'+randomUUID();
    await q(`INSERT INTO bank_reconciliations (id,fecha,banco,tipo,referencia,descripcion,monto_bs,monto_usd,
      estado_conciliacion,vinculado_tipo,vinculado_id,notas)
      VALUES ($1,$2,$3,'credito_ingreso',$4,$5,$6::numeric/100,$7::numeric/100,'conciliado','cierre_cashea',$8,$9)`,
      [movementId,depositDate,bank,reference,'Liquidación mensual de Cashea · '+v.period,expectedCents,v.summary.settlement,v.period,'Movimiento del extracto verificado. No es cobro de factura ni asiento nuevo.']);
  }
  const ins=await q(`INSERT INTO cashea_monthly_closes(period,bank_movement_id,accounting_entry_id,invoice_number,
    snapshot,pdf_name,pdf,request_hash,saved_by,receipt_name,receipt)
    VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING period`,
    [v.period,movementId,a.rows[0].id,invoice,JSON.stringify(v.summary),v.pdfName,v.pdf,v.hash,actor,v.receiptName,v.receipt]);
  if(!ins.rows.length){
    const concurrent=await q('SELECT request_hash FROM cashea_monthly_closes WHERE period=$1',[v.period]);
    if(concurrent.rows[0]?.request_hash!==v.hash) throw new CloseConflict('Ese mes, depósito o factura ya está en otro cierre. No se duplicó el registro.');
  }
  return getSavedClose(q,v.period);
}

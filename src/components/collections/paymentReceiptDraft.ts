import {vatAmountCents} from './vatReceiptDraft.ts';

export function normalizePaymentRate(input:string) {
  const clean=input.trim().replace(',','.');
  return /^\d{1,10}(?:\.\d{1,4})?$/.test(clean)&&Number(clean)>0?clean:null;
}
export function paymentUsdCents(inputBs:string,inputRate:string) {
  const bs=vatAmountCents(inputBs),rate=normalizePaymentRate(inputRate);
  if(bs===null||rate===null) return null;
  const [whole,decimal='']=rate.split('.');
  const divisor=BigInt(whole)*10000n+BigInt(decimal.padEnd(4,'0'));
  const rounded=(BigInt(bs)*10000n*2n+divisor)/(2n*divisor);
  return rounded<=BigInt(Number.MAX_SAFE_INTEGER)?Number(rounded):null;
}
export function exactPaymentRate(day:string,synced:{status:string;officialDate:string;rate:number},historical:Record<string,number>) {
  if(!day) return '';
  const rate=synced.status==='synced'&&synced.officialDate===day?synced.rate:historical[day];
  return Number.isFinite(rate)&&rate>0?(normalizePaymentRate(rate.toFixed(4))||''):'';
}

export type ReadPaymentReceipt = {
  kind:'payment'|'retention'|'notCompleted'|'unknown';
  draft:Partial<{day:string;amountBs:string;reference:string;method:'Transferencia'|'Pago Móvil'}>;
};
const normalizeReceipt=(text:string)=>text.normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase();
export function looksLikeVatRetentionFile(name:string) {
  return /(?:^|[^A-Z0-9])(?:RET(?:ENCION)?[ _.-]+(?:DE[ _.-]+)?IVA|IVA[ _.-]+RETENCION)(?=[^A-Z0-9]|$)/.test(normalizeReceipt(name));
}
function receiptDay(input:string) {
  const parts=input.split(/[/-]/).map(Number);
  const [y,m,d]=parts[0]>=2000?parts:[parts[2],parts[1],parts[0]];
  if(!y||!m||!d) return;
  const iso=[y,m,d].map((part,i)=>String(part).padStart(i===0?4:2,'0')).join('-');
  const date=new Date(iso+'T00:00:00Z');
  return Number.isFinite(date.getTime())&&date.toISOString().startsWith(iso+'T')?iso:undefined;
}
function uniqueReceiptValue(values:Array<string|undefined>) {
  const found=[...new Set(values.filter(Boolean))];
  return found.length===1?found[0]:undefined;
}
export function parsePaymentReceiptDraft(raw:string):ReadPaymentReceipt {
  const text=normalizeReceipt(raw).replace(/\r/g,'');
  if(/COMPROBANTE\s+(?:DE\s+)?RETENCION|IMPUESTO\s+RETENIDO|SUJETO\s+RETENIDO/.test(text)) return {kind:'retention',draft:{}};
  const isMobile=/\bPAGO\s+MOVIL\b/.test(text);
  const isTransfer=/\bTRANSFERENCIA\b/.test(text);
  if(!isMobile&&!isTransfer&&!/COMPROBANTE\s+(?:DE\s+)?PAGO\b/.test(text)) return {kind:'unknown',draft:{}};
  if(/(?:^|\n)\s*(?:(?:ESTADO(?:\s+DE\s+LA\s+OPERACION)?|PAGO|TRANSFERENCIA)\s*[:.-]?\s*)?(?:RECHAZAD[OA]|FALLID[OA]|PENDIENTE|ANULAD[OA]|CANCELAD[OA]|PROGRAMAD[OA]|REVERSAD[OA]|NO\s+PROCESAD[OA])\b/m.test(text)) return {kind:'notCompleted',draft:{}};
  const draft:ReadPaymentReceipt['draft']={};
  const paymentDateLabels=/^\s*FECHA(?:\s+(?:Y\s+HORA|(?:DEL?\s+(?:LA\s+)?)?(?:PAGO|OPERACION|TRANSACCION|TRANSFERENCIA)))?\s*[:.]?\s*((?:20\d{2}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]20\d{2}))\b/;
  const rawLines=text.split('\n').map(line=>line.trim()).filter(Boolean);
  const lines=rawLines.flatMap((line,i)=>{
    const next=rawLines[i+1];
    if(next&&/^(?:FECHA(?: Y HORA| DEL? PAGO| DE OPERACION)?|MONTO(?: TRANSFERIDO| DEL PAGO| RECIBIDO)?(?: \(?(?:BS\.?|VES)\)?)?|REF(?:ERENCIA)?(?: DEL PAGO)?)\s*[:.]?$/.test(line)) return [line,line+' '+next];
    return [line];
  });
  // No adivinar por totales, saldos, comisiones, números de cuenta ni tasas impresas.
  const amounts=lines.map(line=>{
    const match=line.match(/^(?:MONTO(?:\s+(?:DE\s+LA\s+(?:OPERACION|TRANSFERENCIA|TRANSACCION)|TRANSFERIDO|PAGADO|RECIBIDO|DEL\s+PAGO))?|IMPORTE(?:\s+TRANSFERIDO)?)\s*(?:\(?(BS\.?S?\.?|VES)\)?)?\s*[:.]?\s*(?:(BS\.?S?\.?|VES)\s*)?([\d.,]+)\s*(BS\.?S?\.?|VES)?\s*$/);
    if(!match||!(match[1]||match[2]||match[4])) return;
    const n=vatAmountCents(match[3]);
    return n===null?undefined:(n/100).toFixed(2);
  });
  const day=uniqueReceiptValue(lines.map(line=>{const value=line.match(paymentDateLabels)?.[1];return value?receiptDay(value):undefined;}));
  const reference=uniqueReceiptValue(lines.map(line=>line.match(/^(?:(?:N(?:RO|UMERO)\.?\s+(?:DE\s+(?:LA\s+)?)?)?REF(?:ERENCIA)?\.?(?:\s+(?:DEL?\s+)?(?:PAGO|TRANSFERENCIA|OPERACION))?|N(?:RO|UMERO)\.?\s+(?:DE\s+)?(?:OPERACION|TRANSACCION))\s*[:#.]?\s*([A-Z0-9][A-Z0-9-]{3,39})\s*$/)?.[1]).map(value=>value&&/\d/.test(value)?value:undefined));
  const amountBs=uniqueReceiptValue(amounts);
  if(day) draft.day=day;
  if(amountBs) draft.amountBs=amountBs;
  if(reference) draft.reference=reference;
  if(isMobile!==isTransfer) draft.method=isMobile?'Pago Móvil':'Transferencia';
  return {kind:'payment',draft};
}

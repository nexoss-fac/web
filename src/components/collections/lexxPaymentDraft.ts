import {vatAmountCents} from './vatReceiptDraft.ts';

export type LexxInvoice={sale_id:string;invoice_number:string;client_name:string;balance:number;paid:number;retained?:number;currency?:'USD'|'VES'};
const normalized=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase();
const tokens=(s:string):string[]=>Array.from(normalized(s).matchAll(/[A-Z0-9]+/g),m=>m[0]);
const ignore=new Set('A AL CON CUANTO CUANTA CUENTA CUAL CUALES ES EL LA LAS LOS DE DEL DA DAME DIME BUSCA BUSCAME ENCUENTRA REVISA REVISAME SUBE APLICA APLICALE REGISTRA ABONA ABONO PAGO PAGOS PAGADO SALDO DEBE DEUDA FACTURA FACTURAS POR FAVOR LEXX ESTADO ESTA PENDIENTE CLIENTE Y ME VER QUIERO ADJUNTA DOCUMENTO COMPROBANTE ESTE ESTA RECIBO TRANSFERENCIA LIQUIDA PARA CUANTO QUEDA QUEDAN SE SU LE ELLO CORRIGE CORREGIR RECTIFICA RECTIFICAR IMPORTE MONTO'.split(' '));
export function findLexxInvoices(query:string, invoices:LexxInvoice[]) {
  const clean=normalized(query);
  const number=clean.match(/\b[A-Z]{1,6}\s*-\s*\d{1,15}\b/g) || [];
  const exact=number.map(x=>x.replace(/\s/g,''));
  if(exact.length) return invoices.filter(x=>exact.includes(normalized(x.invoice_number).replace(/\s/g,'')));
  const bare=clean.trim().match(/^(?:FACTURA\s+)?(\d{1,15})$/)?.[1];
  if(bare)return invoices.filter(x=>x.invoice_number.match(/\d+$/)?.[0].replace(/^0+(?=\d)/,'')===bare.replace(/^0+(?=\d)/,''));
  const words=tokens(query).filter(t=>t.length>=2&&!ignore.has(t));
  if(!words.length)return [];
  return invoices.filter(x=>{const name=tokens(x.client_name);return words.every(t=>name.includes(t));});
}

export type LexxPaymentDraft={day?:string;amount?:string;ref?:string;invoice?:string;method?:'Transferencia'|'Pago Móvil';retention:boolean;ambiguous:boolean};
export function parseLexxPayment(text:string):LexxPaymentDraft{
  const raw=normalized(text);
  // A tax withholding voucher does not prove a bank payment.
  if(/(?:COMPROBANTE\s+(?:DE\s+)?RETENCION|RET[_ ]IVA|MONTO\s+RETENIDO)/.test(raw))return {retention:true,ambiguous:false};
  const unique=<T,>(xs:T[])=>Array.from(new Set(xs));
  const refs=unique(Array.from(raw.matchAll(/^\s*(?:(?:NUMERO|NRO\.?|NO\.?)\s+(?:DE\s+)?)?REF(?:ERENCIA)?\.?[ \t]*(?:(?:DEL|DE)[ \t]+(?:PAGO|TRANSFERENCIA|OPERACION)[ \t]*)?[:#-]?[ \t]*(\d{5,24})[ \t]*$/gm),m=>m[1]));
  const amounts=unique(Array.from(raw.matchAll(/^\s*(?:MONTO(?:\s+(?:RECIBIDO|TRANSFERIDO|PAGADO|DEPOSITADO|DEL PAGO|DE LA OPERACION))?|IMPORTE(?:\s+TRANSFERIDO)?)\s*[:=]?\s*(?:BS\.?|VES)\s*([\d.,]+)\s*$/gm),m=>vatAmountCents(m[1])).filter((x):x is number=>x!==null&&x>0));
  const days=unique(Array.from(raw.matchAll(/^\s*FECHA(?:\s+(?:DEL PAGO|DE PAGO|DE LA OPERACION|DE OPERACION|DE LA TRANSFERENCIA|DE TRANSFERENCIA))?\s*[:=]?\s*(\d{1,2})[/-](\d{1,2})[/-](20\d{2})(?=\s|$)/gm),m=>m[3]+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0')).filter(day=>{
    const date=new Date(day+'T00:00:00Z');return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day;
  }));
  const invoiceNumbers=unique(Array.from(raw.matchAll(/^\s*(?:(?:NUMERO|NRO\.?)\s+DE\s+)?FACTURA[ \t]*[:#]?[ \t]*([A-Z]{1,6}-\d{1,15}|\d{3,15})[ \t]*$/gm),m=>m[1]));
  const ambiguous=[refs,amounts,days,invoiceNumbers].some(x=>x.length>1)||/\b(?:FT\/TR|DP\/TR)\b/.test(raw);
  if(ambiguous)return {retention:false,ambiguous};
  const method=/\bPAGO\s+MOVIL\b/.test(raw)?'Pago Móvil':/\bTRANSFERENCIA\b/.test(raw)?'Transferencia':undefined;
  return {retention:false,ambiguous,...(invoiceNumbers[0]?{invoice:invoiceNumbers[0]}:{}),ref:refs[0],amount:amounts[0]?(amounts[0]/100).toFixed(2):undefined,day:days[0],method};
}

export function lexxCreditQuery(prompt:string){
  const text=prompt.trim();
  const ids=text.match(/\b[A-Z]{1,6}\s*-\s*\d{1,15}\b/gi)||[];
  if(ids.length)return ids[0].replace(/\s/g,'').toUpperCase();
  const words=text.match(/[\p{L}\p{M}\d]+/gu)||[];
  return words.filter(word=>!ignore.has(normalized(word))).join(' ').slice(0,120);
}

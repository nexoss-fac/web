export type VatReceiptDraft = Partial<Record<'invoice' | 'rif' | 'certificate' | 'issuedOn' | 'invoiceTotalBs' | 'amountBs', string>>;

const normalize = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu,'').replace(/[−–—]/g,'-').replace(/\r/g,'').toUpperCase();
const unique = (values: (string|undefined)[]) => {
  const found=[...new Set(values.filter((v): v is string=>Boolean(v)))];
  return found.length === 1 ? found[0] : undefined;
};
const datePattern='\\d{1,2}[/-]\\d{1,2}[/-]20\\d{2}';
function isoDate(raw:string):string|undefined {
  const [day,month,year]=raw.split(/[/-]/).map(Number);
  const iso=[String(year),String(month).padStart(2,'0'),String(day).padStart(2,'0')].join('-');
  const date=new Date(iso+'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10)===iso ? iso : undefined;
}
function money(raw:string):string|undefined {
  if (!/^(?:\d{1,3}(?:\.\d{3})+,\d{2}|\d{1,3}(?:,\d{3})+\.\d{2}|\d{1,12}[.,]\d{2})$/.test(raw)) return;
  const pos=raw.length-3;
  const digits=raw.slice(0,pos).replace(/[,.]/g,'');
  if (digits.length>12) return;
  return digits+'.'+raw.slice(-2);
}

export function parseVatReceiptDraft(raw:string):{draft:VatReceiptDraft; multiple:boolean} {
  const text=normalize(raw);
  if (!/COMPROBANTE\s+DE\s+RETENCION/.test(text)) return {draft:{},multiple:false};
  const draft:VatReceiptDraft={};
  const set=(key:keyof VatReceiptDraft,value?:string)=>{if(value)draft[key]=value;};
  set('certificate',unique([...text.matchAll(/(?:NRO\.?\s*COMPROBANTE|NUMERO\s+(?:DEL?\s+)?COMPROBANTE)\s*[:.]?[ \t+\-]*([0-9]{6,30})\b/g)].map(m=>m[1])));
  set('issuedOn',unique([...text.matchAll(new RegExp('FECHA\\s+(?:DE\\s+)?EMISION\\s*[:.]?\\s*('+datePattern+')','g'))].map(m=>isoDate(m[1]))));
  const buyer=/^\s*AGENTE\s+DE\s+RETENCION\s*:[\s\S]*?/m;
  const buyerSection=text.slice(text.search(buyer)<0?text.length:text.search(buyer)).split(/^\s*SUJETO\s+RETENIDO\b/m)[0];
  const bounded=buyerSection.length>0&&/^\s*SUJETO\s+RETENIDO\b/m.test(text);
  if (bounded) set('rif',unique([...buyerSection.matchAll(/\b([JGVEPC])\s*-?\s*(\d{8})\s*-?\s*(\d)\b/g)].map(m=>m[1]+m[2]+m[3])));

  const sections=text.split(/INFORMACION\s+DEL\s+IMPUESTO\s+RETENIDO/);
  const rowPattern=new RegExp('^\\s*\\d{1,5}\\s+('+datePattern+')\\s+([A-Z0-9][A-Z0-9./-]{0,58})\\s+(.+)$');
  const rows=sections.slice(1).flatMap(section=>section.split('\n').map(line=>line.match(rowPattern)).filter(m=>m!==null));
  // Do not guess a line or copy the PDF grand total when several invoices are present.
  if (rows.length!==1) return {draft,multiple:rows.length>1};
  const [,rawDate,invoice,remaining]=rows[0];
  const m=remaining.match(/\b01\s*-\s*REG\s+(.+)$/);
  if (!m || !isoDate(rawDate) || !/\d/.test(invoice)) return {draft,multiple:false};
  const tokens=m[1].trim().split(/\s+/);
  if (tokens.length!==6) return {draft,multiple:false};
  const fields=tokens.map(money);
  if (fields.some(value=>!value)) return {draft,multiple:false};
  const [gross,exempt,base,rate,tax,retained]=fields.map(value=>Math.round(Number(value)*100));
  if (retained<=0||retained>tax||gross<=0||Math.abs(exempt+base+tax-gross)>1||rate>10000) return {draft,multiple:false};
  set('invoice',invoice);set('invoiceTotalBs',fields[0]);set('amountBs',fields[5]);
  return {draft,multiple:false};
}

export type VatInvoiceChoice={id:string;invoice:string;rif:string;label:string;totalBs?:string|number|null};

export function vatAmountCents(value:string|number|null|undefined) {
  const raw=String(value??'').trim();
  const normalized=/^\d{1,12}(?:[.,]\d{1,2})?$/.test(raw)?raw.replace(',','.'):money(raw);
  if(!normalized) return null;
  const [whole,decimal='']=normalized.split('.');
  const cents=Number(whole)*100+Number(decimal.padEnd(2,'0'));
  return Number.isSafeInteger(cents)&&cents>0?cents:null;
}
export function vatInvoiceDifferenceBs(expected:string|number|null|undefined,input:string|undefined) {
  const stored=vatAmountCents(expected), actual=vatAmountCents(input);
  return stored===null||actual===null?null:actual-stored;
}
export function formatVatBs(cents:number) {
  return 'Bs '+new Intl.NumberFormat('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2}).format(cents/100);
}
export function vatDraftMatchesInvoice(draft:VatReceiptDraft, choice:VatInvoiceChoice) {
  const clean=(value:string)=>normalize(value).replace(/[^A-Z0-9]/g,'');
  if(draft.rif&&clean(draft.rif)!==clean(choice.rif)) return false;
  if(!draft.invoice) return true;
  const incoming=normalize(draft.invoice).trim();
  const exact=normalize(choice.invoice).trim();
  if(incoming===exact) return true;
  if(!/^\d+$/.test(incoming)) return false;
  const tail=exact.match(/\d+$/)?.[0];
  return Boolean(tail&&incoming.replace(/^0+(?=\d)/,'')===tail.replace(/^0+(?=\d)/,''));
}

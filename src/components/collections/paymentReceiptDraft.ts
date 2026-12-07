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

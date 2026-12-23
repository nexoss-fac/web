import type { ShoeProduct } from '../types.ts';
export type HeldPosLine = { productId:string; quantity:number; customPrice?:number; customCost?:number };
export type HeldPosDraft = { id:string; savedAt:string; lines:HeldPosLine[]; customerName:string; customerLastName:string; customerRif:string; customerPhone:string; customerEmail:string; customerAddress:string; deliveryOrder:string; discountType:'none'|'percent'|'fixed'; discountValue:number; applyIva:boolean; ivaIncluded:boolean; paymentCondition:'contado'|'credito'; creditDays:7|15; customSaleRate:string; isCustomSaleRate:boolean; invoiceDate:string };
type StorageLike = Pick<Storage,'getItem'|'setItem'>;
export function heldPosKey(companyId:string,uid:string):string|null {
  return companyId && uid ? 'nexoss.held-pos.v1:'+encodeURIComponent(companyId)+':'+encodeURIComponent(uid) : null;
}
const finite = (v:unknown): v is number => typeof v==='number' && Number.isFinite(v) && v>=0;
const strings = ['id','savedAt','customerName','customerLastName','customerRif','customerPhone','customerEmail','customerAddress','deliveryOrder','customSaleRate','invoiceDate'] as const;
export function isHeldPosDraft(v:unknown):v is HeldPosDraft {
  if (!v || typeof v!=='object') return false;
  const d=v as HeldPosDraft;
  return strings.every(k=>typeof d[k]==='string') && !!d.id && !!d.savedAt && /^\d{4}-\d{2}-\d{2}$/.test(d.invoiceDate)
    && Array.isArray(d.lines)&&d.lines.length>0&&d.lines.every(l=>l&&typeof l.productId==='string'&&!!l.productId&&Number.isSafeInteger(l.quantity)&&l.quantity>0&&(l.customPrice===undefined||finite(l.customPrice))&&(l.customCost===undefined||finite(l.customCost)))
    && new Set(d.lines.map(l=>l.productId)).size===d.lines.length
    && ['none','percent','fixed'].includes(d.discountType)&&finite(d.discountValue)
    && typeof d.applyIva==='boolean'&&typeof d.ivaIncluded==='boolean'&&typeof d.isCustomSaleRate==='boolean'
    && ['contado','credito'].includes(d.paymentCondition)&&[7,15].includes(d.creditDays);
}
export function readHeldPosDrafts(storage:StorageLike,key:string):HeldPosDraft[] {
  const raw=storage.getItem(key); if(raw===null)return [];
  const rows:unknown=JSON.parse(raw);
  if(!Array.isArray(rows)||!rows.every(isHeldPosDraft)||new Set(rows.map(x=>x.id)).size!==rows.length) throw new Error('No se pudieron leer las ventas en espera.');
  return rows;
}
export function saveHeldPosDrafts(storage:StorageLike,key:string,rows:HeldPosDraft[]):void {
  if(!rows.every(isHeldPosDraft)||rows.length>20)throw new Error('No se pudo guardar la venta en espera (máximo 20).');
  storage.setItem(key,JSON.stringify(rows));
}
export function restoreHeldPosLines(d:HeldPosDraft,products:ShoeProduct[]){
  const byId=new Map(products.map(p=>[p.id,p]));
  return d.lines.map(l=>{
    const product=byId.get(l.productId);
    if(!product||!product.activo||!Number.isFinite(product.stock)||product.stock<l.quantity||['Materia prima','Productos en proceso'].includes(product.clasificacion_inventario||''))throw new Error('El inventario cambió. Conservamos la venta en espera; revisa la disponibilidad antes de retomarla.');
    return {product,quantity:l.quantity,customPrice:l.customPrice,customCost:l.customCost};
  });
}
export function holdBlocked(state:{pendingSubmission:boolean; paymentStarted:boolean; activeModal:boolean; ready:boolean}):boolean {
  return !state.ready||state.pendingSubmission||state.paymentStarted||state.activeModal;
}

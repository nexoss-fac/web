import type { BankMovement, Sale } from '../types.ts';
import { isPointOfSaleAccount, normalizePointOfSaleReference } from './pointOfSaleReference.ts';
import { MAKD_CREDIT_COMPANY_ID } from './makdCreditCompany.ts';

export type PosCloseDraft = {
  companyId: string;
  terminal: string;
  merchant: string;
  lot: string;
  bank: string;
  account: string;
  from: string;
  closeDate: string;
  depositThrough: string;
  gross: string;
  fee: string;
  withholding: string;
  vouchers: string; // voucher; amount in Bs, one per line
  bankReferences: string; // explicit settlement references, one per line
};

export const emptyPosClose = (companyId: string): PosCloseDraft => ({
  companyId, terminal:'', merchant:'', lot:'', bank:'', account:'', from:'', closeDate:'', depositThrough:'',
  gross:'', fee:'', withholding:'', vouchers:'', bankReferences:'',
});

export function canPreviewPosClose(companyId: string, role: string, industry: string) {
  return companyId === MAKD_CREDIT_COMPANY_ID && industry === 'footwear' && (role === 'owner' || role === 'admin');
}

function moneyCents(value: string): number | null {
  const normalized = value.trim().replace(',', '.');
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
function recordedCents(value: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const cents = Math.round(value * 100);
  return Number.isSafeInteger(cents) && Math.abs(value * 100 - cents) < 0.0001 ? cents : null;
}
const dayFormat = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit'});
function isoDay(value: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(value + 'T12:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value ? value : '';
  }
  // Require timezone on timestamps to avoid host-local interpretation.
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return '';
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? dayFormat.format(d) : '';
}
const rows = (text: string) => text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
const normalizeReference = (s: string) => s.trim(); // preserve leading zeros and punctuation

export type PosCloseResult = {
  status: 'revisar' | 'sin-deposito' | 'parcial' | 'diferencia' | 'cuadra';
  issues: string[];
  gross: number | null;
  voucherTotal: number;
  fee: number | null;
  withholding: number | null;
  expected: number | null;
  deposited: number;
  difference: number | null;
  vouchers: {reference:string; cents:number; invoice?:string; state:string}[];
  deposits: {reference:string; cents:number; state:string}[];
};

/** Advisory only. No persistence or ledger writes. Supply only the current authenticated company snapshot. */
export function previewPosClose(d: PosCloseDraft, source: {
  companyId:string; role:string; industry:string; sales: Sale[]; movements: BankMovement[];
}): PosCloseResult {
  const out: PosCloseResult = {status:'revisar',issues:[],gross:null,voucherTotal:0,fee:null,withholding:null,expected:null,deposited:0,difference:null,vouchers:[],deposits:[]};
  if (source.companyId !== d.companyId || !canPreviewPosClose(source.companyId,source.role,source.industry)) {
    out.issues.push('Empresa o permiso no autorizado para el piloto.');
    return out;
  }
  if (![d.terminal,d.merchant,d.lot,d.bank,d.account].every(v => v.trim() && v.trim().length <= 100)) out.issues.push('Indica comercio, terminal, lote, banco y cuenta receptora.');
  if (![d.from,d.closeDate,d.depositThrough].every(v=>isoDay(v)===v && v.length===10) ||
      d.from>d.closeDate || d.closeDate>d.depositThrough) {
    out.issues.push('Fechas de ventas, cierre y acreditación inválidas.');
    return out;
  }
  out.gross=moneyCents(d.gross); out.fee=moneyCents(d.fee); out.withholding=moneyCents(d.withholding);
  if (out.gross===null || out.gross<=0 || out.fee===null || out.withholding===null || out.fee+out.withholding>out.gross) {
    out.issues.push('Importes inválidos. Indica bruto, comisión y retención documentados, incluido 0 si corresponde.');
  } else out.expected=out.gross-out.fee-out.withholding;
  const lines=rows(d.vouchers), refs=rows(d.bankReferences).map(normalizeReference);
  if (!lines.length || lines.length>1000 || refs.length>100) {
    out.issues.push('Introduce entre 1 y 1000 vouchers y hasta 100 referencias de depósito.');
    return out;
  }
  const seen = new Set<string>(), matchedPayments = new Set<string>();
  for (const line of lines) {
    const [reference, amount, ...extra] = line.split(';').map(s=>s.trim());
    const cents = moneyCents(amount ?? '');
    if (!reference || !normalizePointOfSaleReference(reference) || cents===null || cents<=0 || extra.length) {
      out.issues.push('Formato inválido de voucher: referencia;importe Bs (sin separador de miles).'); continue;
    }
    if (seen.has(reference)) {out.issues.push('Voucher duplicado en el cierre: '+reference); continue;}
    seen.add(reference);
    out.voucherTotal+=cents;
    const candidates = source.sales.flatMap(s=>{
      const day=isoDay(s.fecha);
      if (s.estado!=='completada' || !day || day<d.from || day>d.closeDate) return [];
      return s.pagos.filter(p=>isPointOfSaleAccount(p.cuenta) && p.moneda==='Bs' &&
        p.referencia_pos===reference && recordedCents(p.monto)===cents).map(p=>({sale:s,payment:p}));
    });
    const match = candidates[0];
    const key = match ? JSON.stringify([match.sale.id,match.payment.id]) : '';
    if (candidates.length!==1 || matchedPayments.has(key)) {
      const state=candidates.length?'Ambiguo o repetido':'No encontrado';
      out.vouchers.push({reference,cents,state}); out.issues.push('Voucher '+reference+': '+state+'.'); continue;
    }
    matchedPayments.add(key);
    out.vouchers.push({reference,cents,invoice:match.sale.numero_factura,state:'Coincide'});
  }
  if (out.gross!==out.voucherTotal) out.issues.push('La suma de vouchers no coincide con el bruto del cierre.');
  if (new Set(refs).size!==refs.length) out.issues.push('Hay referencias de depósito repetidas.');
  let missingDeposit = false;
  for (const ref of new Set(refs)) {
    if (!ref || ref.length>80) {out.issues.push('Referencia bancaria inválida.'); continue;}
    // Reject duplicate references even if only one matching credit is pending.
    const matches = source.movements.filter(m => m.banco.trim()===d.bank.trim() &&
      normalizeReference(m.referencia)===ref && isoDay(m.fecha)>=d.closeDate && isoDay(m.fecha)<=d.depositThrough);
    if (!matches.length) {
      missingDeposit=true; out.deposits.push({reference:ref,cents:0,state:'No encontrado'}); continue;
    }
    const m=matches[0]; const cents=recordedCents(m.monto_bs);
    if (matches.length!==1 || m.tipo!=='credito_ingreso' || m.estado_conciliacion!=='pendiente' ||
        m.vinculado_id || m.vinculado_tipo || cents===null || m.notas?.startsWith('CASHEA_EXCEL_ROW:')) {
      out.issues.push('Depósito '+ref+': ambiguo, no es crédito POS pendiente o ya está relacionado.');
      out.deposits.push({reference:ref,cents:0,state:'Revisar'}); continue;
    }
    out.deposited+=cents;
    out.deposits.push({reference:ref,cents,state:'Crédito pendiente'});
  }
  if (out.expected!==null) out.difference=out.deposited-out.expected;
  if (out.issues.length) return out;
  if (out.expected===0) out.status='revisar';
  else if (!refs.length || !out.deposited) out.status='sin-deposito';
  else if (missingDeposit) out.status=out.difference!==null && out.difference<0?'parcial':'revisar';
  else if (out.difference===0) out.status='cuadra';
  else out.status=out.difference!<0?'parcial':'diferencia';
  return out;
}

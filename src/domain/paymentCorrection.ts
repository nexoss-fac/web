import type { Currency, SalePayment } from '../types.ts';
import { BANK_TRANSFER } from './saleBankTransfer.ts';
import { isExpenseTransferBank } from './expenseTransfer.ts';
import { normalizePointOfSaleReference } from './pointOfSaleReference.ts';

export const CORRECTABLE_ACCOUNTS = {
  'Efectivo USD': 'USD',
  'Efectivo Bs': 'Bs',
  'Punto de Venta': 'Bs',
  'Pago Móvil (BDV)': 'Bs',
  'Zelle': 'USD',
  'Binance USDT': 'USD',
} as const;
export function isCorrectionAccount(account: string, currency: Currency) {
  return Object.prototype.hasOwnProperty.call(CORRECTABLE_ACCOUNTS, account)
    && CORRECTABLE_ACCOUNTS[account as keyof typeof CORRECTABLE_ACCOUNTS] === currency;
}
export function canCorrectPayment(p: SalePayment) {
  return !!p.id && !p.id.startsWith('pay-bdv-') && p.estado_liquidacion === 'liquidado_inmediato'
    && !p.referencia_bancaria && !p.fecha_conciliacion && !p.banco_acreditado && !p.cuenta_banco_liquidacion
    && (isCorrectionAccount(p.cuenta, p.moneda) || p.cuenta === BANK_TRANSFER);
}
export function parsePaymentCorrection(body: any) {
  const {paymentId, source, sourceCurrency, method, currency, amount, bank} = body ?? {};
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  const reference = typeof body?.reference === 'string' ? body.reference.trim() : '';
  if (typeof paymentId !== 'string' || !paymentId.trim() || paymentId.length > 100 || paymentId.startsWith('pay-bdv-')
    || typeof source !== 'string' || !['USD','Bs'].includes(sourceCurrency) || !(isCorrectionAccount(source,sourceCurrency) || source === BANK_TRANSFER)
    || typeof method !== 'string' || !['USD','Bs'].includes(currency) || !(isCorrectionAccount(method,currency) || method === BANK_TRANSFER)
    || source === method && sourceCurrency === currency
    || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 999999999999
    || Math.abs(amount*100-Math.round(amount*100)) > .0001 || reason.length < 8 || reason.length > 500
    || (method === 'Punto de Venta' && !normalizePointOfSaleReference(reference))
    || (!method.startsWith('Efectivo ') && (!reference || reference.length > 80))
    || (method === BANK_TRANSFER && (typeof bank !== 'string' || !isExpenseTransferBank(bank)))) return null;
  return {paymentId:paymentId.trim(), source, sourceCurrency, method, currency, amount, reason,
    reference:method.startsWith('Efectivo ') ? '' : reference, bank:method === BANK_TRANSFER ? bank.trim() : ''};
}

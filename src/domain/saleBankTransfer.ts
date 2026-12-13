import type { Currency, SalePayment } from '../types.ts';
import { isExpenseTransferBank } from './expenseTransfer.ts';

export const BANK_TRANSFER = 'Transferencia bancaria';
export type TransferDetails = { bank: string; reference: string; currency: Currency };
export const emptySaleTransfer: TransferDetails = { bank: '', reference: '', currency: 'Bs' };

const cents = (amount: number) => Math.round(amount * 100);

export function buildSaleTransfer(id: string, details: TransferDetails, amount: number, exchangeRate: number): SalePayment | null {
  const { currency, bank, reference } = details;
  const rate = currency === 'Bs' ? exchangeRate : 1;
  if (!isExpenseTransferBank(bank) || !reference.trim() || reference.trim().length > 80
    || !Number.isFinite(amount) || cents(amount) < 1 || !Number.isFinite(rate) || rate <= 0) return null;
  const monto = cents(amount) / 100;
  return {
    id, cuenta: BANK_TRANSFER, banco_receptor: bank.trim(), moneda: currency,
    monto, tasa: rate, monto_equivalente_usd: currency === 'Bs' ? monto / rate : monto,
    referencia: reference.trim(),
  };
}

export function salePaymentLabel(payment: Pick<SalePayment, 'cuenta' | 'banco_receptor'>): string {
  return payment.cuenta === BANK_TRANSFER && payment.banco_receptor
    ? `${BANK_TRANSFER} · ${payment.banco_receptor}` : payment.cuenta;
}

export function validateSaleTransfers(payments: unknown, totalUsd: unknown, rate: unknown, condition: unknown): string | null {
  if (!Array.isArray(payments)) return null;
  const transfers = payments.filter(p => p?.cuenta === BANK_TRANSFER);
  if (!transfers.length) return null;
  const references = new Set<string>();
  for (const p of transfers) {
    if (typeof p.banco_receptor !== 'string' || typeof p.referencia !== 'string' ||
        !['Bs', 'USD'].includes(p.moneda)) return 'Completa el banco receptor, la moneda y la referencia de la transferencia.';
    const draft = buildSaleTransfer(p.id, { bank: p.banco_receptor, reference: p.referencia, currency: p.moneda }, Number(p.monto), Number(rate));
    if (!draft || Math.abs(draft.monto_equivalente_usd - Number(p.monto_equivalente_usd)) > 0.005 ||
        !Number.isFinite(Number(p.monto_equivalente_usd)) || Number(p.tasa) !== draft.tasa)
      return 'Verifica el monto, la tasa, el banco receptor y la referencia de la transferencia.';
    const key = p.banco_receptor.trim().toLowerCase() + ':' + p.referencia.toUpperCase().replace(/\s/g, '');
    if (references.has(key)) return 'Esa referencia de transferencia ya está en los pagos de esta factura.';
    references.add(key);
  }
  const hasCashea = payments.some(p => typeof p?.cuenta === 'string' && p.cuenta.toLowerCase().includes('cashea'));
  if (condition === 'credito' && !hasCashea) return 'En una venta a crédito, registra la transferencia al abonar la factura.';
  const total = Number(totalUsd);
  const values = payments.map(p => Number(p?.monto_equivalente_usd));
  const paid = values.reduce((sum, v) => sum + v, 0);
  if (!Number.isFinite(total) || !values.every(v => Number.isFinite(v) && v > 0) ||
      Math.abs(cents(paid) - cents(total)) > 1) return 'Los pagos con transferencia deben cubrir exactamente el total de la factura.';
  return null;
}

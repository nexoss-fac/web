import type { AccountBalance, Currency } from '../types.ts';

const bankKey = (name: string) =>
  name.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ');

export function isExpenseTransferBank(name: string): boolean {
  const value = bankKey(name);
  return value.length > 0 && name.trim().length <= 100 && /[a-z]/.test(value) &&
    !/^(?:banco|transferencia(?: bancaria)?|otro|efectivo\b.*|pago movil\b.*|punto de venta\b.*|pos\b.*|zelle\b.*|binance\b.*|cashea\b.*)$/.test(value);
}

export function findExpenseTransferAccount(
  accounts: readonly AccountBalance[], bank: string, currency: Currency
): AccountBalance | undefined {
  if (!isExpenseTransferBank(bank)) return undefined;
  const matched = accounts.filter(a => a.moneda === currency && bankKey(a.nombre) === bankKey(bank));
  return matched.length === 1 ? matched[0] : undefined;
}

export function expenseTransferBankOptions(accounts: readonly AccountBalance[], banks: readonly string[], currency: Currency) {
  const names = [...accounts.filter(a => a.moneda === currency).map(a => a.nombre), ...banks];
  const result = new Map<string, string>();
  for (const name of names) if (isExpenseTransferBank(name) && !result.has(bankKey(name))) {
    result.set(bankKey(name), name.trim());
  }
  return [...result.values()];
}

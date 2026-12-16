// Voucher for an individual charge, not the bank settlement reference.
export function isPointOfSaleAccount(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const account = value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return /^(?:punto de venta|pos|tarjeta(?: de (?:credito|debito))?)(?:$|[\s(/·-])/.test(account);
}
export function normalizePointOfSaleReference(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const reference = value.trim();
  return /^[0-9a-z][0-9a-z .\/-]{0,39}$/i.test(reference) && /\d/.test(reference) ? reference : null;
}
export function validatePointOfSaleReferences(payments: unknown): string | null {
  if (!Array.isArray(payments)) return null;
  for (const payment of payments) {
    if (isPointOfSaleAccount(payment?.cuenta) &&
        (!normalizePointOfSaleReference(payment.referencia_pos) || payment.referencia_pos !== payment.referencia_pos.trim())) {
      return 'Ingresa la referencia del voucher para cada cobro por punto de venta.';
    }
  }
  return null;
}

export const CLINIC_BILLING = '/api/health/billing';
export const clinicCurrencies = ['USD', 'VES'] as const;
export const clinicPaymentMethods = ['Efectivo', 'Pago móvil', 'Transferencia', 'Tarjeta', 'Otro'] as const;
export type ClinicCurrency = typeof clinicCurrencies[number];

export function clinicMinorUnits(input: unknown): number | null {
  if (typeof input !== 'string' || !/^\d{1,7}(?:[.,]\d{1,2})?$/.test(input.trim())) return null;
  const [units, decimals=''] = input.trim().split(/[.,]/);
  const parsed = Number(units)*100 + Number(decimals.padEnd(2,'0'));
  return parsed > 0 ? parsed : null;
}

export function clinicMoney(cents: number, currency: ClinicCurrency) {
  return new Intl.NumberFormat('es-VE',{style:'currency',currency,currencyDisplay:'code'}).format(cents/100);
}

export function clinicChargeLines(input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 20) return null;
  const all: { service: string; quantity: number; unitCents: number; totalCents: number }[] = [];
  for (const row of input) {
    const service = typeof row?.service === 'string' ? row.service.trim() : '';
    const unitCents = clinicMinorUnits(row?.unitPrice);
    const quantity = row?.quantity;
    if (!service || service.length > 120 || /[\p{Cc}\p{Cf}]/u.test(service) || unitCents === null
      || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return null;
    all.push({service,quantity,unitCents,totalCents:unitCents*quantity});
  }
  const total = all.reduce((s,row)=>s+row.totalCents,0);
  return total > 999_999_999 ? null : {lines:all,total};
}

const dayMs = 86_400_000;

export function caracasDeliveryDay(now = new Date()): string {
  const values = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Caracas', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => values.find(p => p.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function commercialDeliveryDates(value: unknown, now = new Date(), term: 7 | 15 = 15) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > caracasDeliveryDay(now)) return null;
  // Noon in Caracas as a stable anchor for the date selected, not an asserted delivery time.
  const dispatchedAt = new Date(`${value}T12:00:00-04:00`);
  if (!Number.isFinite(dispatchedAt.getTime()) || dispatchedAt.toISOString().slice(0, 10) !== value) return null;
  return { dispatchedAt, dueAt: new Date(dispatchedAt.getTime() + term * dayMs), visitDueAt: new Date(dispatchedAt.getTime() + 3 * dayMs) };
}

export const FITGURT_DELIVERY_COMPANY_ID = 'd20b38eb-6cea-4b5f-85f1-b89b084e3a44';

/** Only new, explicitly selected Fitgurt credit invoices opt into a shorter term. */
export function requestedFitgurtCreditTerm(companyId: string | undefined, condition: unknown, term: unknown): 7 | null | undefined {
  if (term == null) return null;
  if (companyId !== FITGURT_DELIVERY_COMPANY_ID || condition !== 'credito') return undefined;
  return term === 7 ? 7 : term === 15 ? null : undefined;
}

export function commercialCreditTermDays(companyId: string | undefined, storedTerm: unknown): 7 | 15 {
  return companyId === FITGURT_DELIVERY_COMPANY_ID && storedTerm === 7 ? 7 : 15;
}

export function creditTermLabel(storedTerm: unknown): string {
  return storedTerm === 7 ? 'Crédito a 7 días desde la entrega' : 'Crédito';
}

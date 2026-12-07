export type AvailableSaleLot = {
  id: string;
  code: string;
  productId: string;
  expiresOn: string;
  released: boolean;
  availableUnits: number;
};

export type SaleLotAllocation = { lotId: string; units: number };

const validDay = (day: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const time = Date.parse(day);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
};

function eligibleLots(lots: readonly AvailableSaleLot[], productId: string, saleDay: string) {
  return lots.filter(lot => lot.productId === productId && lot.released &&
    validDay(lot.expiresOn) && lot.expiresOn >= saleDay &&
    Number.isSafeInteger(lot.availableUnits) && lot.availableUnits > 0);
}

/** Proposal only; the cashier must confirm the physically delivered lot(s). */
export function suggestSaleLots(lots: readonly AvailableSaleLot[], productId: string, units: number, saleDay: string): SaleLotAllocation[] | null {
  if (!Number.isSafeInteger(units) || units < 1 || !validDay(saleDay)) return null;
  let remaining = units;
  const result: SaleLotAllocation[] = [];
  const sorted = eligibleLots(lots, productId, saleDay).sort((a, b) =>
    a.expiresOn.localeCompare(b.expiresOn) || a.code.localeCompare(b.code) || a.id.localeCompare(b.id));
  const seen = new Set<string>();
  for (const lot of sorted) {
    if (!lot.id || seen.has(lot.id)) return null;
    seen.add(lot.id);
    const used = Math.min(remaining, lot.availableUnits);
    if (used > 0) result.push({ lotId: lot.id, units: used });
    remaining -= used;
  }
  return remaining === 0 ? result : null;
}

/** Must use a transactionally locked availability snapshot on confirmation. */
export function validateSaleLots(lots: readonly AvailableSaleLot[], productId: string, units: number, saleDay: string,
  confirmed: readonly SaleLotAllocation[]): boolean {
  if (!Number.isSafeInteger(units) || units < 1 || !validDay(saleDay) || confirmed.length === 0) return false;
  const eligible = eligibleLots(lots, productId, saleDay);
  const known = new Map(eligible.map(lot => [lot.id, lot.availableUnits]));
  if (known.size !== eligible.length) return false;
  for (const { lotId, units: used } of confirmed) {
    const available = known.get(lotId);
    if (!lotId || available === undefined || !Number.isSafeInteger(used) || used < 1 || used > available || used > units) return false;
    known.delete(lotId);
    units -= used;
  }
  return units === 0;
}

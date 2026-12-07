function nonNegativeNumber(value: string): number | null {
  if (!value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

// A purchase quantity is only a divisor. Stock on hand does not affect the price per unit.
export function getProductionUnitCost(
  mode: 'unit' | 'purchase',
  unitCost: string,
  purchaseTotal: string,
  purchaseQuantity: string,
): number | null {
  if (mode === 'unit') return unitCost.trim() ? nonNegativeNumber(unitCost) : 0;
  const total = nonNegativeNumber(purchaseTotal);
  const quantity = nonNegativeNumber(purchaseQuantity);
  if (total === null || quantity === null || quantity <= 0) return null;
  const cost = total / quantity;
  return Number.isFinite(cost) ? cost : null;
}

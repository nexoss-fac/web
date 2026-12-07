/** Resolve display units only. A presentation is never a conversion factor. */
export function inventoryMovementUnit(presentation: string | null | undefined, quantity: number, footwear = false): string {
  const singular = Math.abs(quantity) === 1;
  if (footwear) return singular ? 'par' : 'pares';

  const unit = (presentation ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  if (/^(g|gr\.?|gramos?(?:\s*\(g\))?)$/.test(unit)) return 'g';
  if (/^(kg|kilogramos?(?:\s*\(kg\))?|kilos?)$/.test(unit)) return 'kg';
  if (/^(l|lt\.?|lts\.?|litros?(?:\s*\(l\))?)$/.test(unit)) return 'L';
  if (/^(ml|mililitros?(?:\s*\(ml\))?)$/.test(unit)) return 'mL';
  if (/^(paq\.?|paquetes?)$/.test(unit)) return singular ? 'paquete' : 'paquetes';
  if (/^cajas?$/.test(unit)) return singular ? 'caja' : 'cajas';
  return singular ? 'unidad' : 'unidades';
}

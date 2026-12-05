type CatalogVariant = { categoria?: string; tipo?: string; talla?: string };
const collator = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

export function catalogVariantLabel(size?: string) {
  return String(size ?? '').trim();
}

function numericSize(size: string): number | undefined {
  const match = /^(?:talla\s+|eu\s*)?(\d{1,3}(?:[.,]\d+)?)(?:\s*eu)?$/i.exec(size);
  return match ? Number(match[1].replace(',', '.')) : undefined;
}

export function compareFootwearSizesDesc(left?: string, right?: string) {
  const a = catalogVariantLabel(left), b = catalogVariantLabel(right);
  if (!a || !b) return a ? -1 : b ? 1 : 0;
  const x = numericSize(a), y = numericSize(b);
  if (x !== undefined && y !== undefined) return y - x;
  if (x !== undefined) return -1;
  if (y !== undefined) return 1;
  return collator.compare(a, b);
}

const isShoe = ({ categoria }: CatalogVariant) =>
  /^(?:calzado|zapatos?)$/i.test(categoria?.trim() || 'Calzado');

export function descendingFootwearTags(products: readonly CatalogVariant[]) {
  return Array.from(new Set(products.map(product => catalogVariantLabel(product.talla)).filter(Boolean)))
    .sort(compareFootwearSizesDesc);
}

export function orderFootwearCatalog<T extends CatalogVariant>(products: readonly T[]): T[] {
  // Leave apparel and accessories in their original places.
  const shoes = products.filter(isShoe).sort((a, b) =>
    collator.compare(a.tipo?.trim() || 'Otros', b.tipo?.trim() || 'Otros')
    || compareFootwearSizesDesc(a.talla, b.talla));
  let index = 0;
  return products.map(product => isShoe(product) ? shoes[index++] : product);
}

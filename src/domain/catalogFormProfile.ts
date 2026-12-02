import { getSectorSchema } from './sectorSchema.ts';
import type { IndustryTemplate } from './companyIndustries.ts';

export function getCatalogFormProfile(industry: IndustryTemplate) {
  const { catalog } = getSectorSchema(industry);
  const footwear = industry === 'footwear';
  return {
    variantLabel: footwear ? 'Talla del Producto' : catalog.variantLabel,
    variantPlaceholder: footwear ? 'Ej. 38, Ajustable, Pack x3...' : catalog.variantLabel === 'Modalidad' ? 'Ej. Presencial, virtual' : 'Ej. Unidad, caja, presentación',
    stockLabel: footwear ? 'Cantidad Física en Stock' : catalog.tracksStock ? `Existencias (${catalog.unitOfMeasure})` : 'Existencias heredadas (si aplica)',
    stockStep: footwear ? '1' : '0.0001',
    defaultVariant: footwear ? '38' : catalog.tracksStock ? 'Unidad' : 'Servicio',
    categories: catalog.categories,
  };
}

// Keep the legacy payload numeric, without truncating fractional inventory.
export function parseCatalogQuantity(value: string, fallback = 0): number {
  if (!value.trim()) return fallback;
  const quantity = Number(value);
  return Number.isFinite(quantity) && quantity >= 0 ? quantity : fallback;
}

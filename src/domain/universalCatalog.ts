import { getVocabulary } from './industryVocabulary.ts';
import type { IndustryTemplate } from './companyIndustries.ts';

/** Read-only compatibility projection. The legacy record remains the source of truth. */
export interface LegacyCatalogRow {
  id: string;
  nombre: string;
  marca?: string | null;
  talla?: string | null;
  sku: string;
  precio: number | string;
  costo: number | string;
  stock: number | string;
  codigo_barras?: string | null;
  modelo?: string | null;
  color?: string | null;
  genero?: string | null;
  es_original?: boolean | null;
}

export function projectCatalogItem(row: LegacyCatalogRow, industry: IndustryTemplate) {
  const vocabulary = getVocabulary(industry);
  return {
    id: row.id,
    name: row.nombre,
    brand: row.marca ?? null,
    sku: row.sku,
    barcode: row.codigo_barras ?? null,
    // Preserve decimal strings exactly; do not round financial or inventory values.
    price: row.precio,
    cost: row.costo,
    stock: row.stock,
    defaultUnitLabel: vocabulary.unitSingular,
    defaultTracksStock: vocabulary.tracksStock,
    variant: { label: vocabulary.variant, value: row.talla ?? null },
    attributes: vocabulary.isFootwear ? {
      model: row.modelo ?? null,
      color: row.color ?? null,
      gender: row.genero ?? null,
      original: row.es_original ?? null,
    } : {},
  };
}

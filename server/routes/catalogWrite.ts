import { getVocabulary } from '../../src/domain/industryVocabulary.ts';
import type { IndustryTemplate } from '../../src/domain/companyIndustries.ts';

// Validate only fields that the existing schema can represent without loss.
export function validateCatalogWrite(input: unknown, industry: IndustryTemplate) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Objeto de producto requerido');
  const p = input as Record<string, unknown>;
  const vocabulary = getVocabulary(industry);
  const allowed = new Set(['id','name','sku','brand','barcode','price','cost','stock','variant','kind','unitOfMeasure','tracksStock']);
  if (Object.keys(p).some(k => !allowed.has(k))) throw new Error('Campo no soportado por el esquema actual');
  function str(key: string, max: number, required = false) {
    const value = p[key];
    if (value == null && !required) return '';
    if (typeof value !== 'string' || value.length > max || (required && !value.trim()) || value.includes('\u0000')) throw new Error(`Campo inválido: ${key}`);
    return value.trim();
  }
  function decimal(key: string, integerDigits: number, scale: number) {
    const value = p[key];
    if (typeof value !== 'string' || !new RegExp(`^\\d{1,${integerDigits}}(?:\\.\\d{1,${scale}})?$`).test(value)) throw new Error(`Decimal inválido: ${key}`);
    return value;
  }
  const kind = vocabulary.tracksStock ? 'product' : 'service';
  if (p.kind !== kind || p.unitOfMeasure !== vocabulary.unitSingular || p.tracksStock !== vocabulary.tracksStock) throw new Error('Tipo, unidad o inventario no compatible con el sector actual');
  const stock = decimal('stock', 10, 4);
  if (!vocabulary.tracksStock && /[1-9]/.test(stock)) throw new Error('Un servicio no admite existencias');
  return { id: str('id',64,true), nombre: str('name',255,true), sku: str('sku',80,true), marca: str('brand',100), codigo_barras: str('barcode',32) || null, talla: str('variant',20,vocabulary.isFootwear), precio: decimal('price',10,2), costo: decimal('cost',10,2), stock };
}

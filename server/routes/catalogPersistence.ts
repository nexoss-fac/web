import { validateCatalogWrite } from './catalogWrite.ts';
import { getVocabulary } from '../../src/domain/industryVocabulary.ts';
import type { IndustryTemplate } from '../../src/domain/companyIndustries.ts';

export class CatalogConflict extends Error {
  constructor(publicStatus: number, message: string) { super(message); this.status = publicStatus; }
  status: number;
}
type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, any>[] }>;

// Caller owns a dedicated tenant connection. Never use a shared control-plane client.
export async function persistCatalog(query: Query, input: unknown, industry: IndustryTemplate, limit: number, mode: 'create' | 'update') {
  const p = validateCatalogWrite(input, industry);
  if (mode === 'update' && !['brand', 'barcode', 'variant'].every(key => Object.hasOwn(input as object, key))) throw new CatalogConflict(400, 'Actualización requiere marca, código de barras y variante explícitos');
  if (!Number.isSafeInteger(limit) || limit < 0) throw new CatalogConflict(403, 'Límite de plan no disponible');
  if (p.codigo_barras && p.codigo_barras.length > 32) throw new CatalogConflict(400, 'Código de barras demasiado largo');
  await query('BEGIN');
  try {
    await query("SET LOCAL lock_timeout = '5s'");
    await query("SET LOCAL statement_timeout = '15s'");
    // Serialize against legacy INSERT/UPDATE/DELETE while checking quota and duplicates.
    await query('LOCK TABLE shoe_products IN SHARE ROW EXCLUSIVE MODE');
    const existing = (await query('SELECT id, stock::text AS stock FROM shoe_products WHERE id = $1', [p.id])).rows[0];
    if (mode === 'create' && existing) throw new CatalogConflict(409, 'Identificador existente');
    if (mode === 'update' && !existing) throw new CatalogConflict(404, 'Producto inexistente');
    // Stock changes belong to inventory movements, not catalog edits.
    const canonical = (s: string) => s.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    if (canonical(p.stock) !== canonical(existing ? String(existing.stock) : '0')) throw new CatalogConflict(409, 'Modifique existencias mediante movimientos de inventario');
    const duplicate = await query("SELECT id FROM shoe_products WHERE id <> $1 AND (lower(btrim(sku)) = lower(btrim($2)) OR ($3::text IS NOT NULL AND codigo_barras = $3)) LIMIT 1", [p.id,p.sku,p.codigo_barras]);
    if (duplicate.rows.length) throw new CatalogConflict(409, 'SKU o código de barras existente');
    const params = [p.id,p.nombre,p.marca,p.talla,p.sku,p.precio,p.costo,p.codigo_barras];
    let result;
    if (mode === 'create') {
      const count = Number((await query('SELECT count(*) AS total FROM shoe_products')).rows[0]?.total);
      if (!Number.isSafeInteger(count) || count >= limit) throw new CatalogConflict(403, 'Límite de productos alcanzado');
      result = await query('INSERT INTO shoe_products (id,nombre,marca,talla,sku,precio,costo,codigo_barras,stock,categoria,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,$9,now()) RETURNING id, precio::text AS precio, costo::text AS costo', [...params,getVocabulary(industry).defaultCategory]);
    } else {
      result = await query('UPDATE shoe_products SET nombre=$2,marca=$3,talla=$4,sku=$5,precio=$6,costo=$7,codigo_barras=$8,updated_at=now() WHERE id=$1 RETURNING id, precio::text AS precio, costo::text AS costo', params);
    }
    if (result.rows.length !== 1) throw new Error('Escritura no confirmada');
    // Reject schemas or triggers that round financial values instead of preserving them.
    const stored = result.rows[0];
    if (canonical(String(stored.precio)) !== canonical(p.precio) || canonical(String(stored.costo)) !== canonical(p.costo)) {
      throw new CatalogConflict(409, 'El esquema no conserva la precisión de precio o costo');
    }
    await query('COMMIT');
    return { saved: true, id: p.id };
  } catch (error) {
    await query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

import type { NeonQueryFunction } from '@neondatabase/serverless';
import type { StockMovement } from '../../src/types.ts';

type StockKind = 'entrada' | 'salida_ajuste' | 'devolucion';
type StockBody = { operationId: string; delta: number; type: StockKind; reason: string };
type Sql = NeonQueryFunction<false, false>;

export const MANUAL_STOCK_SCHEMA = `CREATE TABLE IF NOT EXISTS manual_inventory_adjustments (
  id uuid PRIMARY KEY,
  product_id text NOT NULL,
  actor_id text NOT NULL,
  delta numeric(14,4) NOT NULL,
  movement jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
)`;

export function parseStockAdjustment(body: unknown): StockBody | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { operationId, delta, type, reason } = body as Record<string, unknown>;
  if (typeof operationId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(operationId)
    || typeof delta !== 'number' || !Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 999999999.9999
    || Number(delta.toFixed(4)) !== delta
    || !(type === 'entrada' || type === 'salida_ajuste' || type === 'devolucion')
    || (delta < 0) !== (type === 'salida_ajuste')
    || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500 || reason.includes('\0')) return null;
  return { operationId: operationId.toLowerCase(), delta, type, reason: reason.trim() };
}

export async function adjustNeonStock(sql: Sql, productId: string, input: StockBody, actorId: string, actorLabel: string, exchangeRate: number) {
  // This operation-id lock is taken in a statement before reading the existing
  // result, so a retried request sees the committed result after a timeout.
  const [, [row]] = await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtext(${'nexoss:manual-stock:' + input.operationId.toLowerCase()}))`,
    sql`
      WITH previous_operation AS (
        SELECT product_id, actor_id, delta, movement FROM manual_inventory_adjustments WHERE id = ${input.operationId}::uuid
      ), target AS (
        SELECT id, nombre, sku, talla, marca, stock, costo, stock_minimo
        FROM shoe_products
        WHERE id = ${productId} AND NOT EXISTS (SELECT 1 FROM previous_operation)
        FOR UPDATE
      ), changed AS (
        UPDATE shoe_products p SET stock = t.stock + ${input.delta}::numeric, updated_at = clock_timestamp()
        FROM target t WHERE p.id = t.id AND t.stock + ${input.delta}::numeric BETWEEN 0 AND 9999999999.9999
        RETURNING p.id, p.nombre, p.sku, p.talla, p.marca, p.stock, p.costo, t.stock AS previous_stock
      ), inserted AS (
        INSERT INTO manual_inventory_adjustments (id,product_id,actor_id,delta,movement,created_at)
        SELECT ${input.operationId}::uuid,id,${actorId},${input.delta}::numeric,
          jsonb_build_object('id', ${input.operationId}::text, 'producto_id', id, 'producto_nombre', nombre,
            'sku', COALESCE(sku,''), 'talla', COALESCE(talla::text,''), 'marca', COALESCE(marca,''),
            'tipo', ${input.type}::text, 'cantidad', ${input.delta}::numeric, 'stock_anterior', previous_stock,
            'stock_nuevo', stock, 'motivo', ${input.reason}::text, 'fecha', clock_timestamp(),
            'usuario', ${actorLabel}::text, 'costo_unitario_usd', COALESCE(costo,0),
            'costo_unitario_bs', COALESCE(costo,0) * ${exchangeRate}::numeric, 'tasa_cambio', ${exchangeRate}::numeric),
          clock_timestamp()
        FROM changed RETURNING movement
      )
      SELECT
        (SELECT movement FROM inserted) AS inserted,
        (SELECT movement FROM previous_operation WHERE
          product_id = ${productId} AND actor_id = ${actorId} AND delta = ${input.delta}::numeric
          AND movement->>'tipo' = ${input.type} AND movement->>'motivo' = ${input.reason}) AS replayed,
        EXISTS(SELECT 1 FROM previous_operation) AS operation_exists,
        (SELECT stock FROM target) AS current_stock`,
  ]);
  const movement = (row?.inserted || row?.replayed) as StockMovement | null;
  if (movement) return { success: true as const, stock: Number(movement.stock_nuevo), movement, alreadyApplied: Boolean(row.replayed) };
  if (row?.operation_exists) return { success: false as const, code: 'OPERACION_DISTINTA' };
  if (row?.current_stock == null) return { success: false as const, code: 'PRODUCTO_NO_ENCONTRADO' };
  return { success: false as const, code: 'CANTIDAD_INVALIDA', stock: Number(row.current_stock) };
}

export function mergeManualStockMovements<T extends { id?: unknown; fecha?: unknown }>(manual: T[], existing: T[]): T[] {
  const seen = new Set<unknown>();
  return [...manual, ...existing].filter(item => {
    if (!item?.id) return Boolean(item);
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  }).sort((a,b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
}

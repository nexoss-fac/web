// Per-tenant database. Updating the singleton row serializes concurrent allocations;
// the durable counter is never reset by an inventory import or product deletion.
export const INTERNAL_BARCODE_COUNTER_SQL = `
  CREATE TABLE IF NOT EXISTS inventory_barcode_counter (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_number BIGINT NOT NULL CHECK (last_number BETWEEN 0 AND 999999999)
  )
`;

export const INTERNAL_BARCODE_FUNCTION_SQL = `
  CREATE OR REPLACE FUNCTION next_inventory_internal_barcode()
  RETURNS TEXT LANGUAGE sql VOLATILE AS $barcode$
    INSERT INTO inventory_barcode_counter (id, last_number)
    SELECT 1, COALESCE(MAX(SUBSTRING(codigo_barras FROM 3)::BIGINT), 0) + 1
    FROM shoe_products WHERE codigo_barras ~ '^NX[0-9]{1,9}$'
    ON CONFLICT (id) DO UPDATE
      SET last_number = GREATEST(inventory_barcode_counter.last_number + 1, EXCLUDED.last_number)
    RETURNING 'NX' || LPAD(last_number::TEXT, 9, '0');
  $barcode$
`;

export function barcodeInput(input: unknown): string | null {
  return typeof input === 'string' ? input.trim() || null : null;
}

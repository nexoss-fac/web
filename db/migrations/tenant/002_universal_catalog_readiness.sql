-- Apply only to a disposable tenant database first. No data rewrite or deletion.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.shoe_products ADD COLUMN IF NOT EXISTS codigo_barras VARCHAR(32);
ALTER TABLE public.shoe_products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now();
-- Refuse incompatible precision instead of silently rounding historical stock.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='shoe_products' AND column_name='stock' AND data_type='numeric' AND (numeric_scale IS NULL OR (numeric_scale >= 4 AND numeric_precision-numeric_scale >= 10))) THEN
    RAISE EXCEPTION 'Tenant stock precision requires separate reviewed migration';
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS shoe_products_universal_sku_lookup ON public.shoe_products (lower(btrim(sku)));
COMMIT;

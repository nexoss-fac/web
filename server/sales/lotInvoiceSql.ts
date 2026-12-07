// Disabled until this company is explicitly enabled and physical opening balances are reconciled.
export const LOT_INVOICE_SCHEMA = `CREATE TABLE IF NOT EXISTS sale_lot_inventory (
  company_id text NOT NULL, batch_id uuid NOT NULL, product_id text NOT NULL,
  opening_units integer NOT NULL CHECK (opening_units >= 0),
  available_units integer NOT NULL CHECK (available_units BETWEEN 0 AND opening_units),
  PRIMARY KEY(company_id,batch_id,product_id),
  FOREIGN KEY(company_id,batch_id) REFERENCES production_multi_batches(company_id,id),
  FOREIGN KEY(product_id) REFERENCES shoe_products(id)
);
CREATE INDEX IF NOT EXISTS sale_lot_inventory_product ON sale_lot_inventory(company_id,product_id);`;

// Called in the same SQL transaction as the invoice, before changing the local cache.
export const APPLY_INVOICE_LOTS = `CREATE OR REPLACE FUNCTION nexoss_apply_invoice_lots(
  v_company text, v_sale_id text, v_today date
) RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_items jsonb; v_result jsonb := '[]'::jsonb; v_line jsonb; v_lot jsonb;
  v_product text; v_is_tracked boolean; v_units integer; v_charged integer;
  v_quantity numeric; v_lot_id uuid; v_lot_code text; v_confirmed jsonb;
  v_item_products text[] := ARRAY[]::text[]; v_seen_lots uuid[];
BEGIN
  SELECT items INTO STRICT v_items FROM sales_transactions WHERE id=v_sale_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM sales_transactions candidate JOIN sales_transactions issued ON issued.id=v_sale_id
    AND candidate.numero_factura=issued.numero_factura AND candidate.id<>issued.id) THEN
    RAISE EXCEPTION 'Ese número de factura ya está registrado en esta empresa.' USING ERRCODE='P0001';
  END IF;
  IF jsonb_typeof(v_items) IS DISTINCT FROM 'array' OR jsonb_array_length(v_items)=0 THEN
    RAISE EXCEPTION 'No hay renglones de venta.' USING ERRCODE='P0001';
  END IF;
  FOR v_line IN SELECT x FROM jsonb_array_elements(v_items) x ORDER BY x->>'producto_id' LOOP
    v_product := v_line->>'producto_id';
    IF COALESCE(v_product,'')='' OR v_product=ANY(v_item_products) THEN
      RAISE EXCEPTION 'La venta requiere productos identificados sin duplicados.' USING ERRCODE='P0001';
    END IF;
    v_item_products := array_append(v_item_products,v_product);
    v_quantity := (v_line->>'cantidad')::numeric;
    IF v_quantity IS NULL OR v_quantity <= 0 OR v_quantity > 100000000 THEN
      RAISE EXCEPTION 'Cantidad de venta inválida.' USING ERRCODE='P0001';
    END IF;
    -- Serialize stock for this presentation before touching any lot balances.
    PERFORM 1 FROM shoe_products WHERE id=v_product AND stock>=v_quantity FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Existencia insuficiente. Actualiza la venta.' USING ERRCODE='P0001'; END IF;
    SELECT EXISTS (SELECT 1 FROM sale_lot_inventory WHERE company_id=v_company AND product_id=v_product) INTO v_is_tracked;
    IF NOT v_is_tracked AND EXISTS(SELECT 1 FROM production_multi_batches b, jsonb_array_elements(b.data->'outputs') o
      WHERE b.company_id=v_company AND b.released_at IS NOT NULL AND o->>'id'=v_product) THEN
      RAISE EXCEPTION 'Debes conciliar el inventario de esta presentación antes de venderla por lote.' USING ERRCODE='P0001';
    END IF;
    v_line := v_line - 'confirmedLots';
    IF v_is_tracked THEN
      IF v_quantity <> trunc(v_quantity) THEN RAISE EXCEPTION 'El lote necesita unidades enteras.' USING ERRCODE='P0001'; END IF;
      v_units:=v_quantity::integer;
      v_confirmed := '[]'::jsonb;
      v_seen_lots := ARRAY[]::uuid[];
      v_charged := 0;
      IF jsonb_typeof(v_line->'lotSelection') IS DISTINCT FROM 'array' OR
        jsonb_array_length(v_line->'lotSelection') NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'Confirma el lote físico antes de cobrar.' USING ERRCODE='P0001';
      END IF;
      FOR v_lot IN SELECT x FROM jsonb_array_elements(v_line->'lotSelection') x ORDER BY x->>'lotId' LOOP
        IF COALESCE(v_lot->>'lotId','') !~ '^[a-fA-F0-9-]{36}$' OR
           COALESCE(v_lot->>'units','') !~ '^[1-9][0-9]{0,8}$' THEN
          RAISE EXCEPTION 'Selección de lote inválida.' USING ERRCODE='P0001';
        END IF;
        v_lot_id := (v_lot->>'lotId')::uuid;
        v_quantity := (v_lot->>'units')::integer;
        IF v_lot_id=ANY(v_seen_lots) OR v_quantity > v_units-v_charged THEN
          RAISE EXCEPTION 'Las unidades confirmadas no coinciden con la venta.' USING ERRCODE='P0001';
        END IF;
        v_seen_lots := array_append(v_seen_lots,v_lot_id);
        UPDATE sale_lot_inventory i SET available_units=i.available_units-v_quantity::integer
        FROM production_multi_batches b
        WHERE i.company_id=v_company AND i.product_id=v_product AND i.batch_id=v_lot_id
          AND b.company_id=i.company_id AND b.id=i.batch_id AND b.released_at IS NOT NULL AND b.expires_on>=v_today
          AND i.available_units>=v_quantity
        RETURNING b.batch_code INTO v_lot_code;
        IF NOT FOUND THEN RAISE EXCEPTION 'El lote ya no está disponible en esa cantidad. Actualiza la venta.' USING ERRCODE='P0001'; END IF;
        v_confirmed := v_confirmed || jsonb_build_array(jsonb_build_object('lotId',v_lot_id,'batchCode',v_lot_code,'units',v_quantity));
        v_charged := v_charged + v_quantity::integer;
      END LOOP;
      IF v_charged<>v_units THEN RAISE EXCEPTION 'Confirma un lote para cada unidad.' USING ERRCODE='P0001'; END IF;
      v_line := jsonb_set(v_line,'{confirmedLots}',v_confirmed);
    ELSIF v_line ? 'lotSelection' THEN
      RAISE EXCEPTION 'Esa presentación no tiene trazabilidad activa.' USING ERRCODE='P0001';
    END IF;
    UPDATE shoe_products SET stock=stock-(v_line->>'cantidad')::numeric,updated_at=clock_timestamp() WHERE id=v_product;
    v_result := v_result || jsonb_build_array(v_line - 'lotSelection');
  END LOOP;
  UPDATE sales_transactions SET items=v_result WHERE id=v_sale_id;
  RETURN v_result;
END $$;`;

export const VOID_INVOICE_LOTS = `CREATE OR REPLACE FUNCTION nexoss_void_invoice_lots(
  v_company text, v_sale_id text, v_reason text
) RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_sale sales_transactions%ROWTYPE; v_line jsonb; v_lot jsonb;
  v_product text; v_units numeric;
BEGIN
  SELECT * INTO v_sale FROM sales_transactions WHERE id=v_sale_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_sale.estado='anulada' THEN RETURN jsonb_build_object('items',v_sale.items,'alreadyVoided',true); END IF;
  FOR v_line IN SELECT x FROM jsonb_array_elements(v_sale.items) x ORDER BY x->>'producto_id' LOOP
    v_product:=v_line->>'producto_id';
    v_units:=(v_line->>'cantidad')::numeric;
    UPDATE shoe_products SET stock=stock+v_units, updated_at=clock_timestamp() WHERE id=v_product;
    IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró el producto para revertir el inventario.' USING ERRCODE='P0001'; END IF;
    FOR v_lot IN SELECT x FROM jsonb_array_elements(COALESCE(v_line->'confirmedLots','[]'::jsonb)) x ORDER BY x->>'lotId' LOOP
      UPDATE sale_lot_inventory SET available_units=available_units+(v_lot->>'units')::integer
      WHERE company_id=v_company AND product_id=v_product AND batch_id=(v_lot->>'lotId')::uuid;
      IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró el lote de la factura para anularla.' USING ERRCODE='P0001'; END IF;
    END LOOP;
  END LOOP;
  UPDATE sales_transactions SET estado='anulada',motivo_anulacion=v_reason,anulada_at=clock_timestamp() WHERE id=v_sale_id;
  RETURN jsonb_build_object('items',v_sale.items,'alreadyVoided',false);
END $$;`;

/** One-time physical reconciliation, not exposed to the POS or executed by startup. */
export const OPEN_INVOICE_LOT = `CREATE OR REPLACE FUNCTION nexoss_open_invoice_lot(
  v_company text, v_lot uuid, v_product text, v_units integer, v_today date
) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_stock numeric; v_produced integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('nexoss:multi-batch:' || v_company));
  SELECT stock INTO STRICT v_stock FROM shoe_products WHERE id=v_product FOR UPDATE;
  SELECT (o->>'quantity')::integer INTO v_produced FROM production_multi_batches b,
    jsonb_array_elements(b.data->'outputs') o
    WHERE b.id=v_lot AND b.company_id=v_company AND o->>'id'=v_product AND b.released_at IS NOT NULL AND b.expires_on>=v_today;
  IF v_produced IS NULL OR v_units<1 OR v_units>v_produced OR v_stock<>v_units THEN
    RAISE EXCEPTION 'El lote y las existencias físicas necesitan conciliación.' USING ERRCODE='P0001';
  END IF;
  IF EXISTS(SELECT 1 FROM sale_lot_inventory WHERE company_id=v_company AND product_id=v_product) THEN
    RAISE EXCEPTION 'La presentación ya tiene trazabilidad activa.' USING ERRCODE='P0001';
  END IF;
  INSERT INTO sale_lot_inventory VALUES(v_company,v_lot,v_product,v_units,v_units);
END $$;`;

export const MN_RECTIFICATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS nexoss_mn_invoice_rectifications (
  original_sale_id text PRIMARY KEY, original_invoice text NOT NULL UNIQUE,
  replacement_sale_id text NOT NULL UNIQUE, replacement_invoice text NOT NULL UNIQUE,
  actor_uid text NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (original_sale_id <> replacement_sale_id AND original_invoice <> replacement_invoice)
);
`;

export const MN_RECTIFICATION_FUNCTION = String.raw`
CREATE OR REPLACE FUNCTION nexoss_rectify_unprinted_mn(
  p_original text, p_expected text, p_actor text, p_reason text, p_rate numeric
) RETURNS TABLE(invoice text, already_saved boolean) LANGUAGE plpgsql AS $$
DECLARE
  v_old sales_transactions%ROWTYPE;
  v_link record;
  v_last integer;
  v_hold text;
  v_old_number integer;
  v_previous integer;
  v_new_number integer;
  v_new_invoice text;
  v_new_id text;
  v_item record;
  v_updated integer;
BEGIN
  IF p_actor IS NULL OR length(p_actor) NOT BETWEEN 1 AND 160
    OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 12 AND 500
    OR p_expected IS NULL OR p_expected !~ '^MN-[0-9]{6,9}$' THEN
    RAISE EXCEPTION USING ERRCODE='P0110', MESSAGE='Faltan el número autorizado o el motivo de rectificación.';
  END IF;

  -- Same lock as ordinary issuance. A retry resolves to the same replacement.
  SELECT last_number, checkout_id INTO v_last, v_hold FROM invoice_sequences WHERE id='MN' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0110', MESSAGE='No existe el contador de la serie MN.'; END IF;
  SELECT * INTO v_link FROM nexoss_mn_invoice_rectifications r WHERE r.original_sale_id=p_original;
  IF FOUND THEN
    IF v_link.replacement_invoice <> p_expected THEN
      RAISE EXCEPTION USING ERRCODE='P0110', MESSAGE='La venta ya tiene otro reemplazo registrado.';
    END IF;
    RETURN QUERY SELECT v_link.replacement_invoice::text, true;
    RETURN;
  END IF;

  SELECT * INTO v_old FROM sales_transactions s WHERE s.id=p_original FOR UPDATE;
  IF NOT FOUND OR v_old.numero_factura IS NULL OR v_old.numero_factura !~ '^MN-[0-9]{6,9}$'
    OR v_old.estado IS DISTINCT FROM 'anulada' OR v_old.anulada_at IS NULL
    OR v_old.condicion_pago IS DISTINCT FROM 'credito' OR v_old.pagos IS DISTINCT FROM '[]'::jsonb
    OR v_old.estado_cashea IS DISTINCT FROM 'sin_cashea'
    OR COALESCE(v_old.total_cashea_pendiente_usd,0) <> 0 OR COALESCE(v_old.total_positivo_inmediato_usd,0) <> 0
    OR (v_old.fecha AT TIME ZONE 'America/Caracas')::date IS DISTINCT FROM (NOW() AT TIME ZONE 'America/Caracas')::date
    OR p_rate IS DISTINCT FROM v_old.tasa_cambio
    OR v_hold IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='P0110', MESSAGE='Solo aplica a una venta MN a crédito, anulada hoy, sin pagos ni reserva activa y con la misma tasa.';
  END IF;
  IF EXISTS (SELECT 1 FROM accounting_entries a WHERE a.origen_id=p_original OR a.documento=v_old.numero_factura)
    OR EXISTS (SELECT 1 FROM nexoss_collection_payments a WHERE a.sale_id=p_original)
    OR EXISTS (SELECT 1 FROM nexoss_collection_delivery_proofs a WHERE a.sale_id=p_original)
    OR EXISTS (SELECT 1 FROM nexoss_invoice_email_logs a WHERE a.sale_id=p_original)
    OR EXISTS (SELECT 1 FROM nexoss_dispatch_followups a WHERE a.sale_id=p_original OR a.invoice_number=v_old.numero_factura)
    OR EXISTS (SELECT 1 FROM nexoss_vat_retentions_received a WHERE a.sale_id=p_original)
    OR EXISTS (SELECT 1 FROM nexoss_customer_orders a WHERE a.invoice_sale_id=p_original)
    OR EXISTS (SELECT 1 FROM cashea_monthly_closes a WHERE a.invoice_number=v_old.numero_factura) THEN
    RAISE EXCEPTION USING ERRCODE='P0110', MESSAGE='La factura tiene movimientos asociados. Debe revisarse con Contabilidad.';
  END IF;
  v_old_number := SUBSTRING(v_old.numero_factura FROM '[0-9]+$')::integer;
  IF v_last <> v_old_number THEN
    RAISE EXCEPTION USING ERRCODE='P0110', MESSAGE='El número original ya no coincide con el contador vigente.';
  END IF;
  SELECT GREATEST(100,COALESCE(MAX(SUBSTRING(f.numero_factura FROM '[0-9]+$')::integer),0))
    INTO v_previous FROM sales_transactions f
    WHERE f.id<>p_original AND (f.numero_factura ~ '^MN-[0-9]+$' OR f.numero_factura ~ '^[0-9]+$')
      AND NOT EXISTS (SELECT 1 FROM nexoss_mn_invoice_rectifications r WHERE r.original_sale_id=f.id);
  v_new_number := v_previous+1;
  v_new_invoice := 'MN-' || LPAD(v_new_number::text,GREATEST(6,LENGTH(v_new_number::text)),'0');
  IF v_new_number >= v_old_number OR v_new_invoice <> p_expected
    OR EXISTS (SELECT 1 FROM sales_transactions f WHERE f.numero_factura=v_new_invoice) THEN
    RAISE EXCEPTION USING ERRCODE='P0110', MESSAGE='El número indicado no corresponde al primer espacio después del historial vigente.';
  END IF;

  IF v_old.items IS NULL OR jsonb_typeof(v_old.items)<>'array' OR jsonb_array_length(v_old.items)=0
    OR EXISTS (SELECT 1 FROM jsonb_to_recordset(v_old.items) i(producto_id text,cantidad numeric)
      WHERE i.producto_id IS NULL OR i.cantidad IS NULL OR i.cantidad <= 0) THEN
    RAISE EXCEPTION USING ERRCODE='P0110', MESSAGE='Los productos de la factura original no permiten una rectificación automática.';
  END IF;
  FOR v_item IN SELECT i.producto_id, SUM(i.cantidad) AS cantidad
    FROM jsonb_to_recordset(v_old.items) i(producto_id text,cantidad numeric)
    GROUP BY i.producto_id ORDER BY i.producto_id
  LOOP
    UPDATE shoe_products SET stock=stock-v_item.cantidad WHERE id=v_item.producto_id AND stock>=v_item.cantidad;
    GET DIAGNOSTICS v_updated=ROW_COUNT;
    IF v_updated<>1 THEN RAISE EXCEPTION USING ERRCODE='P0110', MESSAGE='Inventario insuficiente o producto no identificado. No se emitió la rectificación.'; END IF;
  END LOOP;
  v_new_id := gen_random_uuid()::text;
  INSERT INTO sales_transactions(
    id,numero_factura,cliente_nombre,cliente_apellido,cliente_rif,cliente_telefono,cliente_correo,cliente_direccion,orden_entrega,condicion_pago,
    subtotal_usd,descuento_usd,aplica_iva,iva_incluido,porcentaje_iva,iva_monto_usd,total_usd,total_bs,
    costo_total_usd,ganancia_neta_usd,tasa_cambio,items,pagos,fecha,usuario,notas,estado,
    total_positivo_inmediato_usd,total_cashea_pendiente_usd,estado_cashea
  ) VALUES (
    v_new_id,v_new_invoice,v_old.cliente_nombre,v_old.cliente_apellido,v_old.cliente_rif,v_old.cliente_telefono,v_old.cliente_correo,v_old.cliente_direccion,v_old.orden_entrega,'credito',
    v_old.subtotal_usd,v_old.descuento_usd,v_old.aplica_iva,v_old.iva_incluido,v_old.porcentaje_iva,v_old.iva_monto_usd,v_old.total_usd,v_old.total_bs,
    v_old.costo_total_usd,v_old.ganancia_neta_usd,v_old.tasa_cambio,v_old.items,'[]'::jsonb,NOW(),'Propietario',
    CONCAT_WS(E'\n',NULLIF(v_old.notas,''),'Sustituye el registro interno anulado '||v_old.numero_factura||'.'), 'completada',0,0,'sin_cashea'
  );
  IF (to_jsonb(v_old)->'plazo_credito_dias') = '7'::jsonb THEN
    UPDATE sales_transactions SET plazo_credito_dias=7 WHERE id=v_new_id;
  END IF;
  INSERT INTO nexoss_mn_invoice_rectifications(original_sale_id,original_invoice,replacement_sale_id,replacement_invoice,actor_uid,reason)
    VALUES(p_original,v_old.numero_factura,v_new_id,v_new_invoice,p_actor,btrim(p_reason));
  UPDATE invoice_sequences SET last_number=v_new_number,updated_at=NOW() WHERE id='MN';
  RETURN QUERY SELECT v_new_invoice,false;
END;
$$;
`;

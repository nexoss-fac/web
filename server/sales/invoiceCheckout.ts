export const INVOICE_CHECKOUT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const INVOICE_CHECKOUT_FUNCTION = `
CREATE OR REPLACE FUNCTION nexoss_invoice_checkout(
  p_prefix text, p_draft text, p_action text, p_invoice text DEFAULT NULL
) RETURNS TABLE(status text, invoice text, revision text) LANGUAGE plpgsql AS $$
DECLARE
  v_last integer;
  v_owner text;
  v_invoice text;
  v_number integer;
  v_mn_last integer;
  v_unscoped_last integer;
  v_mn_expected text;
BEGIN
  IF p_prefix NOT IN ('MK', 'MN') OR p_action NOT IN ('preview', 'status', 'hold', 'release', 'issue', 'issue-direct', 'recover')
    OR (p_action <> 'preview' AND (p_draft IS NULL OR (p_action <> 'recover' AND p_draft !~ '^[0-9a-f-]{36}$'))) THEN
    RAISE EXCEPTION 'Solicitud de numeración inválida';
  END IF;
  -- The display and restore paths do not take the checkout lock or create a reservation.
  IF p_action = 'preview' THEN
    SELECT GREATEST(
      COALESCE((SELECT s.last_number FROM invoice_sequences s WHERE s.id = p_prefix), CASE WHEN p_prefix = 'MN' THEN 100 ELSE 0 END),
      COALESCE(MAX(SUBSTRING(f.numero_factura FROM '[0-9]+$')::integer), 0)) + 1
      INTO v_number FROM sales_transactions f
      WHERE (f.numero_factura LIKE p_prefix || '-%' OR f.numero_factura ~ '^[0-9]+$')
        AND (p_prefix <> 'MN' OR NOT EXISTS (SELECT 1 FROM nexoss_mn_invoice_rectifications r WHERE r.original_sale_id=f.id));
    RETURN QUERY SELECT 'preview'::text, p_prefix || '-' || LPAD(v_number::text, GREATEST(6, LENGTH(v_number::text)), '0'), NULL::text;
    RETURN;
  END IF;

  IF p_action = 'status' THEN
    RETURN QUERY SELECT 'issued'::text, f.numero_factura::text, NULL::text FROM sales_transactions f WHERE f.id = p_draft;
    IF FOUND THEN RETURN; END IF;
    IF EXISTS (SELECT 1 FROM invoice_checkout_cancelled c WHERE c.id = p_draft) THEN
      RETURN QUERY SELECT 'cancelled'::text, NULL::text, NULL::text;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'held'::text, s.checkout_invoice, NULL::text
      FROM invoice_sequences s WHERE s.id = p_prefix AND s.checkout_id = p_draft AND s.checkout_invoice IS NOT NULL;
    IF NOT FOUND THEN RETURN QUERY SELECT 'empty'::text, NULL::text, NULL::text; END IF;
    RETURN;
  END IF;

  INSERT INTO invoice_sequences (id, last_number)
  VALUES (p_prefix, CASE WHEN p_prefix = 'MN' THEN 100 ELSE 0 END)
  ON CONFLICT (id) DO NOTHING;
  SELECT s.last_number, s.checkout_id, s.checkout_invoice
    INTO v_last, v_owner, v_invoice FROM invoice_sequences s WHERE s.id = p_prefix FOR UPDATE;

  -- A counter or legacy reservation cannot move Macizo ahead of its issued history.
  -- Annulled invoices still occupy their number.
  IF p_prefix = 'MN' AND p_action IN ('issue', 'issue-direct', 'hold') THEN
    SELECT GREATEST(100, COALESCE(MAX(SUBSTRING(f.numero_factura FROM '[0-9]+$')::integer)
        FILTER (WHERE f.numero_factura ~ '^MN-[0-9]+$'), 0)),
      COALESCE(MAX(SUBSTRING(f.numero_factura FROM '[0-9]+$')::integer)
        FILTER (WHERE f.numero_factura ~ '^[0-9]+$'), 0)
      INTO v_mn_last, v_unscoped_last
      FROM sales_transactions f
      WHERE (f.numero_factura ~ '^MN-[0-9]+$' OR f.numero_factura ~ '^[0-9]+$')
        AND NOT EXISTS (SELECT 1 FROM nexoss_mn_invoice_rectifications r WHERE r.original_sale_id=f.id);
    IF v_last > v_mn_last OR v_unscoped_last > v_mn_last THEN
      RAISE EXCEPTION USING ERRCODE = 'P0103', MESSAGE = 'La numeración de Macizo no coincide con su historial';
    END IF;
    v_number := v_mn_last + 1;
    v_mn_expected := 'MN-' || LPAD(v_number::text, GREATEST(6, LENGTH(v_number::text)), '0');
    IF v_owner IS NOT NULL AND v_owner = p_draft AND v_invoice IS DISTINCT FROM v_mn_expected THEN
      RAISE EXCEPTION USING ERRCODE = 'P0103', MESSAGE = 'El número reservado de Macizo no es el siguiente del historial';
    END IF;
  END IF;

  IF p_action NOT IN ('issue', 'issue-direct') THEN
    RETURN QUERY SELECT 'issued'::text, f.numero_factura::text, NULL::text FROM sales_transactions f WHERE f.id = p_draft;
    IF FOUND THEN RETURN; END IF;
  END IF;

  IF p_action = 'hold' AND EXISTS (SELECT 1 FROM invoice_checkout_cancelled c WHERE c.id = p_draft) THEN
    RETURN QUERY SELECT 'cancelled'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  IF p_action = 'recover' THEN
    IF v_owner IS NULL OR v_invoice IS DISTINCT FROM p_invoice OR p_draft IS DISTINCT FROM MD5(v_owner) THEN
      RETURN QUERY SELECT 'changed'::text, NULL::text, NULL::text;
      RETURN;
    END IF;
    INSERT INTO invoice_checkout_cancelled (id) VALUES (v_owner) ON CONFLICT DO NOTHING;
    UPDATE invoice_sequences SET checkout_id = NULL, checkout_invoice = NULL WHERE id = p_prefix;
    RETURN QUERY SELECT 'released'::text, v_invoice, NULL::text;
  ELSIF p_action = 'release' THEN
    IF v_owner = p_draft THEN
      INSERT INTO invoice_checkout_cancelled (id) VALUES (v_owner) ON CONFLICT DO NOTHING;
      UPDATE invoice_sequences SET checkout_id = NULL, checkout_invoice = NULL WHERE id = p_prefix;
    END IF;
    RETURN QUERY SELECT 'released'::text, NULL::text, NULL::text;
  ELSIF p_action = 'issue-direct' THEN
    -- This branch is only called from INSERT sales_transactions, in the sale
    -- transaction. The row lock spans the insert and stock/account changes.
    IF v_owner IS NOT NULL AND v_owner <> p_draft THEN
      RAISE EXCEPTION USING ERRCODE = 'P0101', MESSAGE = 'Hay una reserva anterior sin resolver';
    END IF;
    IF EXISTS (SELECT 1 FROM invoice_checkout_cancelled c WHERE c.id = p_draft) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0102', MESSAGE = 'Este borrador ya se liberó';
    END IF;
    IF v_owner IS NULL THEN
      IF p_invoice IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0102', MESSAGE = 'No se admite un número fijado antes de facturar';
      END IF;
      SELECT GREATEST(v_last, COALESCE(MAX(SUBSTRING(f.numero_factura FROM '[0-9]+$')::integer), 0)) + 1
        INTO v_number FROM sales_transactions f
        WHERE (f.numero_factura LIKE p_prefix || '-%' OR f.numero_factura ~ '^[0-9]+$')
        AND (p_prefix <> 'MN' OR NOT EXISTS (SELECT 1 FROM nexoss_mn_invoice_rectifications r WHERE r.original_sale_id=f.id));
      v_invoice := p_prefix || '-' || LPAD(v_number::text, GREATEST(6, LENGTH(v_number::text)), '0');
    ELSIF v_invoice IS NULL OR (p_invoice IS NOT NULL AND p_invoice IS DISTINCT FROM v_invoice) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0102', MESSAGE = 'Este borrador no coincide con el número reservado';
    END IF;
    IF EXISTS (SELECT 1 FROM sales_transactions f WHERE f.numero_factura = v_invoice) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0102', MESSAGE = 'Ese número ya fue emitido';
    END IF;
    UPDATE invoice_sequences SET last_number = GREATEST(last_number, SUBSTRING(v_invoice FROM '[0-9]+$')::integer),
      checkout_id = NULL, checkout_invoice = NULL, updated_at = NOW() WHERE id = p_prefix;
    RETURN QUERY SELECT 'issued'::text, v_invoice, NULL::text;
  ELSIF p_action = 'issue' THEN
    IF v_owner IS DISTINCT FROM p_draft OR v_invoice IS NULL OR v_invoice IS DISTINCT FROM p_invoice THEN
      RAISE EXCEPTION 'El número no está fijado para esta venta. Vuelve a Facturación y revisa el número antes de emitir.';
    END IF;
    IF EXISTS (SELECT 1 FROM sales_transactions f WHERE f.numero_factura = v_invoice) THEN
      RAISE EXCEPTION 'Ese número ya fue emitido. Revisa el historial antes de repetir la venta.';
    END IF;
    UPDATE invoice_sequences SET last_number = GREATEST(last_number, SUBSTRING(v_invoice FROM '[0-9]+$')::integer),
      checkout_id = NULL, checkout_invoice = NULL, updated_at = NOW() WHERE id = p_prefix;
    RETURN QUERY SELECT 'issued'::text, v_invoice, NULL::text;
  ELSE
    IF v_owner IS NOT NULL AND v_owner <> p_draft THEN
      RETURN QUERY SELECT 'busy'::text, v_invoice, MD5(v_owner);
      RETURN;
    END IF;
    IF v_owner IS NULL THEN
      SELECT GREATEST(v_last, COALESCE(MAX(SUBSTRING(f.numero_factura FROM '[0-9]+$')::integer), 0)) + 1
        INTO v_number FROM sales_transactions f
        WHERE (f.numero_factura LIKE p_prefix || '-%' OR f.numero_factura ~ '^[0-9]+$')
        AND (p_prefix <> 'MN' OR NOT EXISTS (SELECT 1 FROM nexoss_mn_invoice_rectifications r WHERE r.original_sale_id=f.id));
      v_invoice := p_prefix || '-' || LPAD(v_number::text, GREATEST(6, LENGTH(v_number::text)), '0');
      UPDATE invoice_sequences SET checkout_id = p_draft, checkout_invoice = v_invoice WHERE id = p_prefix;
    END IF;
    RETURN QUERY SELECT 'held'::text, v_invoice, NULL::text;
  END IF;
END;
$$
`;

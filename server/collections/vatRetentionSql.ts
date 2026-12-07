// Private fiscal evidence. Nothing is added to cash payments or the public fiscal folder.
export const VAT_RETENTION_SCHEMA = `CREATE TABLE IF NOT EXISTS nexoss_vat_retentions_received (
  id uuid PRIMARY KEY, sale_id text NOT NULL REFERENCES sales_transactions(id),
  agent_rif text NOT NULL, certificate_no text NOT NULL, issued_on date NOT NULL,
  amount_bs numeric(18,2) NOT NULL CHECK (amount_bs>0),
  invoice_total_bs numeric(18,2) NOT NULL CHECK (invoice_total_bs>0),
  amount_usd numeric(14,2) NOT NULL CHECK (amount_usd>0),
  invoice_rate numeric(20,8) NOT NULL CHECK (invoice_rate>0),
  pdf bytea NOT NULL CHECK (octet_length(pdf)>0 AND octet_length(pdf)<=5242880),
  pdf_sha256 text NOT NULL, recorded_by text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(sale_id,agent_rif,certificate_no), UNIQUE(sale_id,pdf_sha256)
);`;
export const VAT_RETENTION_INDEX = `CREATE INDEX IF NOT EXISTS nexoss_vat_retentions_sale ON nexoss_vat_retentions_received(sale_id);`;

export const FITGURT_RECEIVABLE_SQL = `CREATE OR REPLACE FUNCTION nexoss_receivable_parts(
  v_sale text, v_payment_json jsonb
) RETURNS TABLE(cash_usd numeric, vat_usd numeric, vat_bs numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT COALESCE((SELECT SUM(
    CASE WHEN COALESCE(p->>'monto_equivalente_usd',p->>'monto_usd','') ~ '^[0-9]+([.][0-9]+)?$'
    THEN COALESCE(p->>'monto_equivalente_usd',p->>'monto_usd')::numeric ELSE 0 END)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_payment_json)='array' THEN v_payment_json ELSE '[]'::jsonb END) p),0)
    + COALESCE((SELECT sum(amount_usd) FROM nexoss_collection_payments WHERE sale_id=v_sale),0),
    COALESCE((SELECT sum(amount_usd) FROM nexoss_vat_retentions_received WHERE sale_id=v_sale),0),
    COALESCE((SELECT sum(amount_bs) FROM nexoss_vat_retentions_received WHERE sale_id=v_sale),0)
$$;`;

export const APPLY_VAT_RETENTION = `CREATE OR REPLACE FUNCTION nexoss_receive_vat_retention(
  v_id uuid,v_invoice text,v_rif text,v_certificate text,v_issued date,v_amount_bs numeric,v_invoice_total_bs numeric,
  v_pdf_base64 text,v_sha text,v_actor text
) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  s sales_transactions%ROWTYPE; prior nexoss_vat_retentions_received%ROWTYPE; 
  v_matches integer; v_usd numeric; v_cash numeric; v_ret_usd numeric; v_ret_bs numeric; v_remaining numeric; v_invoice_rate numeric;
BEGIN
  SELECT count(*) INTO v_matches FROM sales_transactions
  WHERE (upper(trim(numero_factura))=v_invoice OR
    (v_invoice ~ '^[0-9]+$' AND ltrim(substring(numero_factura from '[0-9]+$'),'0')=ltrim(v_invoice,'0')))
    AND regexp_replace(upper(COALESCE(cliente_rif,'')),'[^A-Z0-9]','','g')=v_rif;
  IF v_matches<>1 THEN RAISE EXCEPTION 'El número de factura y el RIF no identifican una sola venta.' USING ERRCODE='P0001'; END IF;
  SELECT * INTO STRICT s FROM sales_transactions
  WHERE (upper(trim(numero_factura))=v_invoice OR
    (v_invoice ~ '^[0-9]+$' AND ltrim(substring(numero_factura from '[0-9]+$'),'0')=ltrim(v_invoice,'0')))
    AND regexp_replace(upper(COALESCE(cliente_rif,'')),'[^A-Z0-9]','','g')=v_rif FOR UPDATE;
  IF COALESCE(s.estado,'completada')<>'completada' OR s.aplica_iva IS NOT TRUE
    OR COALESCE(s.iva_monto_usd,0)<=0 OR COALESCE(s.total_bs,0)<=0 OR COALESCE(s.total_usd,0)<=0 THEN
    RAISE EXCEPTION 'La factura debe estar vigente y tener IVA discriminado.' USING ERRCODE='P0001';
  END IF;
  IF v_invoice_total_bs IS DISTINCT FROM round(s.total_bs,2) THEN
    RAISE EXCEPTION 'El total en bolívares del comprobante no coincide con la factura guardada.' USING ERRCODE='P0001';
  END IF;
  v_invoice_rate:=s.total_bs/s.total_usd;
  IF v_issued < (s.fecha AT TIME ZONE 'America/Caracas')::date
    OR v_issued > (now() AT TIME ZONE 'America/Caracas')::date
    OR v_amount_bs<=0 OR round(v_amount_bs,2)<>v_amount_bs THEN
    RAISE EXCEPTION 'Revisa la fecha y el monto en bolívares del comprobante.' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO prior FROM nexoss_vat_retentions_received 
   WHERE sale_id=s.id AND (pdf_sha256=v_sha OR (agent_rif=v_rif AND certificate_no=v_certificate));
  SELECT cash_usd,vat_usd,vat_bs INTO v_cash,v_ret_usd,v_ret_bs FROM nexoss_receivable_parts(s.id,s.pagos);
  IF prior.id IS NOT NULL THEN
    IF prior.certificate_no<>v_certificate OR prior.issued_on<>v_issued OR prior.amount_bs<>v_amount_bs OR prior.invoice_total_bs<>v_invoice_total_bs OR prior.pdf_sha256<>v_sha THEN
      RAISE EXCEPTION 'Ese comprobante ya está vinculado con datos distintos.' USING ERRCODE='P0001';
    END IF;
    RETURN jsonb_build_object('id',prior.id,'invoice',s.numero_factura,'amountUsd',prior.amount_usd,
      'remaining',greatest(0,round(s.total_usd-v_cash-v_ret_usd,2)),'duplicate',true);
  END IF;
  v_usd:=round(v_amount_bs/v_invoice_rate,2);
  IF v_usd<=0 OR v_ret_bs+v_amount_bs>round(s.iva_monto_usd*v_invoice_rate,2)
    OR v_ret_usd+v_usd>round(s.iva_monto_usd,2)
    OR v_usd>round(s.total_usd-v_cash-v_ret_usd,2) THEN
    RAISE EXCEPTION 'El monto supera el IVA de la factura o su saldo pendiente.' USING ERRCODE='P0001';
  END IF;
  INSERT INTO nexoss_vat_retentions_received(id,sale_id,agent_rif,certificate_no,issued_on,amount_bs,invoice_total_bs,amount_usd,invoice_rate,pdf,pdf_sha256,recorded_by)
    VALUES(v_id,s.id,v_rif,v_certificate,v_issued,v_amount_bs,v_invoice_total_bs,v_usd,v_invoice_rate,decode(v_pdf_base64,'base64'),v_sha,v_actor);
  v_remaining:=greatest(0,round(s.total_usd-v_cash-v_ret_usd-v_usd,2));
  UPDATE nexoss_dispatch_followups SET status=CASE WHEN v_remaining=0 THEN 'paid' ELSE 'partial' END,updated_at=now()
    WHERE sale_id=s.id AND status IN ('open','partial','paid');
  RETURN jsonb_build_object('id',v_id,'invoice',s.numero_factura,'amountUsd',v_usd,'remaining',v_remaining,'duplicate',false);
END $$;`;

export const ADD_FITGURT_CASH = `CREATE OR REPLACE FUNCTION nexoss_add_collection_cash(
  v_id text,v_sale text,v_amount numeric,v_bs numeric,v_rate numeric,v_method text,v_ref text,v_actor text
) RETURNS numeric LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE s sales_transactions%ROWTYPE; v_cash numeric; v_ret numeric; v_remaining numeric;
BEGIN
  SELECT * INTO STRICT s FROM sales_transactions WHERE id=v_sale FOR UPDATE;
  IF COALESCE(s.estado,'completada')<>'completada' OR NOT EXISTS
      (SELECT 1 FROM nexoss_dispatch_followups WHERE sale_id=s.id AND status IN ('open','partial')) THEN
    RAISE EXCEPTION 'No hay una cobranza activa para la factura.' USING ERRCODE='P0001';
  END IF;
  SELECT cash_usd,vat_usd INTO v_cash,v_ret FROM nexoss_receivable_parts(s.id,s.pagos);
  v_remaining:=round(s.total_usd-v_cash-v_ret,2);
  IF v_amount<=0 OR round(v_amount,2)<>v_amount OR v_amount>v_remaining THEN
    RAISE EXCEPTION 'El cobro supera el saldo disponible o el monto no es válido.' USING ERRCODE='P0001';
  END IF;
  INSERT INTO nexoss_collection_payments(id,sale_id,amount_usd,amount_bs,exchange_rate,method,reference,recorded_by_uid)
    VALUES(v_id,v_sale,v_amount,v_bs,v_rate,v_method,v_ref,v_actor);
  v_remaining:=v_remaining-v_amount;
  UPDATE nexoss_dispatch_followups SET status=CASE WHEN v_remaining=0 THEN 'paid' ELSE 'partial' END,updated_at=now() WHERE sale_id=v_sale;
  RETURN v_remaining;
END $$;`;

// Protect accounting history from direct state changes that bypass the original voucher.
export const VAT_RETENTION_VOID_GUARD = `CREATE OR REPLACE FUNCTION nexoss_guard_vat_retention_invoice()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF (TG_OP='DELETE' OR NEW.estado='anulada' OR NEW.total_usd IS DISTINCT FROM OLD.total_usd OR NEW.total_bs IS DISTINCT FROM OLD.total_bs
      OR NEW.iva_monto_usd IS DISTINCT FROM OLD.iva_monto_usd OR NEW.aplica_iva IS DISTINCT FROM OLD.aplica_iva
      OR NEW.numero_factura IS DISTINCT FROM OLD.numero_factura OR NEW.cliente_rif IS DISTINCT FROM OLD.cliente_rif
      OR NEW.tasa_cambio IS DISTINCT FROM OLD.tasa_cambio)
    AND EXISTS(SELECT 1 FROM nexoss_vat_retentions_received WHERE sale_id=OLD.id) THEN
    RAISE EXCEPTION 'Esta factura tiene una retención vinculada. Solicita su revisión contable antes de modificarla o anularla.' USING ERRCODE='P0001';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NEW.pagos IS DISTINCT FROM OLD.pagos
    AND EXISTS(SELECT 1 FROM nexoss_vat_retentions_received WHERE sale_id=OLD.id)
    AND (SELECT cash_usd+vat_usd FROM nexoss_receivable_parts(OLD.id,NEW.pagos))>NEW.total_usd THEN
    RAISE EXCEPTION 'El pago supera el saldo después de la retención.' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;`;
export const VAT_RETENTION_VOID_TRIGGER=`CREATE OR REPLACE TRIGGER nexoss_vat_retention_invoice_guard
  BEFORE UPDATE OR DELETE ON sales_transactions FOR EACH ROW EXECUTE FUNCTION nexoss_guard_vat_retention_invoice();`;

// Neon prepares each query, so each entry must be exactly one SQL statement.
export const VAT_RETENTION_INSTALL_STATEMENTS = [VAT_RETENTION_SCHEMA, VAT_RETENTION_INDEX, FITGURT_RECEIVABLE_SQL,
  APPLY_VAT_RETENTION, ADD_FITGURT_CASH, VAT_RETENTION_VOID_GUARD, VAT_RETENTION_VOID_TRIGGER] as const;

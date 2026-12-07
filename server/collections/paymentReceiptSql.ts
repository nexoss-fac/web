export const COLLECTION_PAYMENT_RECEIPT_SCHEMA=`CREATE TABLE IF NOT EXISTS nexoss_collection_payment_receipts (
  payment_id text PRIMARY KEY REFERENCES nexoss_collection_payments(id) ON DELETE RESTRICT,
  payment_day date NOT NULL,
  rate_source text NOT NULL CHECK (rate_source IN ('recorded','manual')),
  original_name text NOT NULL,
  media_type text NOT NULL CHECK (media_type IN ('application/pdf','image/jpeg','image/png')),
  sha256 text NOT NULL UNIQUE,
  original bytea NOT NULL CHECK (octet_length(original)>0 AND octet_length(original)<=5242880),
  created_at timestamptz NOT NULL DEFAULT now()
)`;

export const CONCILIATE_COLLECTION_PAYMENT=`CREATE OR REPLACE FUNCTION nexoss_conciliate_collection_payment(
  v_id text,v_sale text,v_bs numeric,v_rate numeric,v_day date,v_method text,v_reference text,v_actor text,
  v_file text,v_mime text,v_content text,v_hash text,v_rate_source text
) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  s sales_transactions%ROWTYPE; saved record; v_amount numeric; v_remaining numeric; v_cash numeric; v_ret numeric;
BEGIN
  SELECT * INTO s FROM sales_transactions WHERE id=v_sale FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Factura no encontrada.' USING ERRCODE='P0001'; END IF;
  IF v_day IS NULL OR v_day>(now() AT TIME ZONE 'America/Caracas')::date OR
      s.fecha IS NULL OR v_day<(s.fecha AT TIME ZONE 'America/Caracas')::date THEN
    RAISE EXCEPTION 'La fecha del pago no puede ser anterior a la factura ni posterior a hoy.' USING ERRCODE='P0001';
  END IF;
  IF v_bs<=0 OR v_rate<=0 OR v_rate_source NOT IN ('recorded','manual') THEN
    RAISE EXCEPTION 'Monto, tasa o fuente inválidos.' USING ERRCODE='P0001';
  END IF;
  v_amount:=round(v_bs/v_rate,2);
  IF v_amount<=0 THEN RAISE EXCEPTION 'El monto equivale a menos de un céntimo de dólar.' USING ERRCODE='P0001'; END IF;
  SELECT p.id,p.sale_id,p.amount_bs,p.exchange_rate,p.reference,p.method,r.payment_day
    INTO saved FROM nexoss_collection_payment_receipts r JOIN nexoss_collection_payments p ON p.id=r.payment_id
    WHERE r.sha256=v_hash;
  IF FOUND THEN
    IF saved.sale_id<>s.id OR saved.amount_bs<>v_bs OR saved.exchange_rate<>v_rate OR saved.payment_day<>v_day OR
       saved.reference<>v_reference OR saved.method<>v_method THEN
      RAISE EXCEPTION 'El comprobante ya está registrado con otra factura o datos distintos.' USING ERRCODE='P0001';
    END IF;
    SELECT cash_usd,vat_usd INTO v_cash,v_ret FROM nexoss_receivable_parts(s.id,s.pagos);
    RETURN jsonb_build_object('id',saved.id,'remaining',greatest(0,round(s.total_usd-v_cash-v_ret,2)),'amountUsd',v_amount,'duplicate',true);
  END IF;
  IF EXISTS(SELECT 1 FROM nexoss_collection_payments p WHERE p.sale_id=s.id AND regexp_replace(upper(p.reference),'[^A-Z0-9]','','g')=v_reference) THEN
    RAISE EXCEPTION 'Ya existe un abono con esta referencia en la factura. Revísalo antes de registrar otro.' USING ERRCODE='P0001';
  END IF;
  -- Same invoice lock and balance checks as cash and VAT. The document and payment commit together.
  v_remaining:=nexoss_add_collection_cash(v_id,s.id,v_amount,v_bs,v_rate,v_method,v_reference,v_actor);
  UPDATE nexoss_collection_payments SET paid_at=(v_day::timestamp AT TIME ZONE 'America/Caracas') WHERE id=v_id;
  INSERT INTO nexoss_collection_payment_receipts(payment_id,payment_day,rate_source,original_name,media_type,sha256,original)
    VALUES(v_id,v_day,v_rate_source,v_file,v_mime,v_hash,decode(v_content,'base64'));
  RETURN jsonb_build_object('id',v_id,'remaining',v_remaining,'amountUsd',v_amount,'duplicate',false);
END $$;`;

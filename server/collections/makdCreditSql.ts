export const MAKD_CREDIT_PAYMENT_TABLE = `CREATE TABLE IF NOT EXISTS nexoss_collection_payments (
  id text PRIMARY KEY, sale_id text NOT NULL,
  amount_usd numeric(14,2) NOT NULL CHECK (amount_usd > 0),
  amount_bs numeric(18,2) NOT NULL DEFAULT 0,
  exchange_rate numeric(14,4) NOT NULL DEFAULT 1,
  method text NOT NULL, reference text NOT NULL DEFAULT '',
  paid_at timestamptz NOT NULL DEFAULT now(), recorded_by_uid text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
)`;
export const MAKD_CREDIT_PAYMENT_INDEX = `CREATE INDEX IF NOT EXISTS nexoss_collection_payments_sale_idx ON nexoss_collection_payments (sale_id, paid_at)`;

export const MAKD_CUSTOMER_CREDIT = `CREATE OR REPLACE FUNCTION nexoss_makd_is_customer_credit(v_condition text,v_status text,v_payments jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
 SELECT COALESCE(v_condition='credito',false) AND COALESCE(v_status,'completada')='completada'
 AND NOT EXISTS (
   SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_payments)='array' THEN v_payments ELSE '[]'::jsonb END) p
   WHERE COALESCE(p->>'cuenta','') ILIKE '%cashea%' OR p->>'estado_liquidacion'='pendiente_banco'
 )
$$`;

export const MAKD_CREDIT_PAID = `CREATE OR REPLACE FUNCTION nexoss_makd_credit_paid(v_sale text,v_payments jsonb)
RETURNS numeric LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT round(COALESCE((SELECT sum(CASE
   WHEN COALESCE(p->>'monto_equivalente_usd',p->>'monto_usd','') ~ '^[0-9]{1,14}([.][0-9]{1,8})?$'
   THEN COALESCE(p->>'monto_equivalente_usd',p->>'monto_usd')::numeric ELSE 0 END)
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_payments)='array' THEN v_payments ELSE '[]'::jsonb END) p),0)
   + COALESCE((SELECT sum(amount_usd) FROM nexoss_collection_payments WHERE sale_id=v_sale),0),2)
$$`;

export const MAKD_ADD_CREDIT_PAYMENT = `CREATE OR REPLACE FUNCTION nexoss_makd_add_credit_payment(
  v_id text, v_sale text, v_currency text, v_amount numeric, v_rate numeric, v_method text, v_ref text, v_actor text
) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE s sales_transactions%ROWTYPE; prior nexoss_collection_payments%ROWTYPE;
  v_usd numeric; v_bs numeric; remaining numeric;
BEGIN
  IF v_currency IS NULL OR v_currency NOT IN ('USD','Bs') OR v_amount IS NULL OR v_amount<=0
    OR v_amount>9999999999.99 OR v_amount<>round(v_amount,2)
    OR v_rate IS NULL OR (v_currency='USD' AND v_rate<>1)
    OR (v_currency='Bs' AND (v_rate<=0 OR v_rate>9999999999.9999 OR v_rate<>round(v_rate,4)))
    OR v_method IS NULL OR v_method NOT IN ('Efectivo','Transferencia','Pago móvil','Punto de venta','Zelle','Otro') THEN
    RAISE EXCEPTION 'Revisa el monto, la moneda, la tasa y el método del abono.' USING ERRCODE='P0001';
  END IF;
  IF v_currency='Bs' THEN v_usd:=round(v_amount/v_rate,2); v_bs:=v_amount;
  ELSE v_usd:=v_amount; v_bs:=0; END IF;
  -- Serializa abonos simultáneos de una misma factura; la venta original no se modifica.
  SELECT * INTO s FROM sales_transactions WHERE id=v_sale FOR UPDATE;
  IF NOT FOUND OR NOT nexoss_makd_is_customer_credit(s.condicion_pago,s.estado,s.pagos) THEN
    RAISE EXCEPTION 'La factura no está disponible para abonos de crédito.' USING ERRCODE='P0001';
  END IF;
  remaining:=round(s.total_usd-nexoss_makd_credit_paid(s.id,s.pagos),2);
  SELECT * INTO prior FROM nexoss_collection_payments WHERE id=v_id;
  IF FOUND THEN
    IF prior.sale_id<>s.id OR prior.amount_usd<>v_usd OR prior.amount_bs<>v_bs OR prior.exchange_rate<>v_rate
      OR prior.method<>v_method OR prior.reference<>v_ref OR prior.recorded_by_uid<>v_actor THEN
      RAISE EXCEPTION 'La solicitud ya fue usada con datos distintos. Consulta el historial antes de reintentar.' USING ERRCODE='P0001';
    END IF;
    RETURN jsonb_build_object('remaining',greatest(0,remaining),'duplicate',true);
  END IF;
  IF v_usd<=0 OR v_usd>remaining THEN
    RAISE EXCEPTION 'El abono debe ser positivo y no superar el saldo pendiente.' USING ERRCODE='P0001';
  END IF;
  IF v_ref<>'' AND EXISTS (
    SELECT 1 FROM nexoss_collection_payments WHERE sale_id=s.id AND lower(method)=lower(v_method) AND lower(trim(reference))=lower(v_ref)
  ) THEN
    RAISE EXCEPTION 'Ya existe un abono con esta referencia en la factura. Revisa el historial.' USING ERRCODE='P0001';
  END IF;
  INSERT INTO nexoss_collection_payments(id,sale_id,amount_usd,amount_bs,exchange_rate,method,reference,recorded_by_uid)
    VALUES(v_id,s.id,v_usd,v_bs,v_rate,v_method,v_ref,v_actor);
  RETURN jsonb_build_object('remaining',remaining-v_usd,'duplicate',false);
END $$`;

export const MAKD_CREDIT_GUARD = `CREATE OR REPLACE FUNCTION nexoss_guard_makd_credit_invoice()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.estado IS NOT DISTINCT FROM OLD.estado AND NEW.id IS NOT DISTINCT FROM OLD.id
   AND NEW.total_usd IS NOT DISTINCT FROM OLD.total_usd AND NEW.pagos IS NOT DISTINCT FROM OLD.pagos
   AND NEW.condicion_pago IS NOT DISTINCT FROM OLD.condicion_pago
   AND NEW.numero_factura IS NOT DISTINCT FROM OLD.numero_factura THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM nexoss_collection_payments WHERE sale_id=OLD.id AND id LIKE 'makd-credit:%') THEN
   RAISE EXCEPTION 'Esta factura registra abonos. Revisa su conciliación antes de modificarla o anularla.' USING ERRCODE='P0001';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$`;
export const MAKD_CREDIT_TRIGGER = `CREATE OR REPLACE TRIGGER nexoss_makd_credit_invoice_guard
 BEFORE UPDATE OR DELETE ON sales_transactions FOR EACH ROW EXECUTE FUNCTION nexoss_guard_makd_credit_invoice()`;

export const MAKD_CREDIT_SCHEMA = [
  MAKD_CREDIT_PAYMENT_TABLE, MAKD_CREDIT_PAYMENT_INDEX, MAKD_CUSTOMER_CREDIT, MAKD_CREDIT_PAID,
  MAKD_ADD_CREDIT_PAYMENT, MAKD_CREDIT_GUARD, MAKD_CREDIT_TRIGGER,
] as const;

export const COLLECTION_RECEIPT_CORRECTION_SCHEMA=`CREATE TABLE IF NOT EXISTS nexoss_collection_receipt_corrections (
  id uuid PRIMARY KEY,
  payment_id text NOT NULL REFERENCES nexoss_collection_payment_receipts(payment_id) ON DELETE RESTRICT,
  old_bs numeric NOT NULL, new_bs numeric NOT NULL, old_usd numeric NOT NULL, new_usd numeric NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 12 AND 450),
  recorded_by_uid text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
)`;

export const CORRECT_COLLECTION_RECEIPT=`CREATE OR REPLACE FUNCTION nexoss_correct_collection_receipt(
  v_id uuid,v_sale text,v_payment text,v_expected numeric,v_new numeric,v_reason text,v_actor text
) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  s sales_transactions%ROWTYPE; p nexoss_collection_payments%ROWTYPE;
  v_before record; v_new_usd numeric; v_cash numeric; v_ret numeric; v_remaining numeric;
BEGIN
  -- Same ordering as regular collection and IVA: the invoice is locked first.
  SELECT * INTO s FROM sales_transactions WHERE id=v_sale FOR UPDATE;
  IF NOT FOUND OR COALESCE(s.estado,'completada')<>'completada' OR COALESCE(s.total_usd,0)<=0 OR NOT EXISTS
    (SELECT 1 FROM nexoss_dispatch_followups WHERE sale_id=v_sale AND status IN ('open','partial','paid')) THEN
    RAISE EXCEPTION 'No hay una factura de cobranza vigente para rectificar.' USING ERRCODE='P0001';
  END IF;
  SELECT a.* INTO p FROM nexoss_collection_payments a JOIN nexoss_collection_payment_receipts r ON r.payment_id=a.id
    WHERE a.id=v_payment AND a.sale_id=s.id FOR UPDATE OF a;
  IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró el abono original con comprobante.' USING ERRCODE='P0001'; END IF;
  SELECT cash_usd,vat_usd INTO v_cash,v_ret FROM nexoss_receivable_parts(s.id,s.pagos);
  SELECT * INTO v_before FROM nexoss_collection_receipt_corrections WHERE id=v_id;
  IF FOUND THEN
    IF v_before.payment_id=v_payment AND v_before.old_bs=v_expected AND v_before.new_bs=v_new
       AND v_before.reason=v_reason AND v_before.recorded_by_uid=v_actor AND p.amount_bs=v_new THEN
      RETURN jsonb_build_object('remaining',greatest(0,round(s.total_usd-v_cash-v_ret,2)),'amountUsd',p.amount_usd,'duplicate',true);
    END IF;
    RAISE EXCEPTION 'La rectificación cambió; vuelve a consultar el abono.' USING ERRCODE='P0001';
  END IF;
  IF p.amount_bs IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'El monto original cambió; vuelve a consultar el abono.' USING ERRCODE='P0001';
  END IF;
  IF v_new IS NULL OR v_new<=0 OR v_new=v_expected OR round(v_new,2)<>v_new OR COALESCE(p.exchange_rate,0)<=0
    OR v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 12 AND 450 THEN
    RAISE EXCEPTION 'Revisa el nuevo importe y el motivo.' USING ERRCODE='P0001';
  END IF;
  v_new_usd:=round(v_new/p.exchange_rate,2);
  v_remaining:=round(s.total_usd-(v_cash-p.amount_usd)-v_ret-v_new_usd,2);
  IF v_new_usd<=0 OR v_remaining<0 THEN
    RAISE EXCEPTION 'El importe no es válido o supera el saldo que admite la factura.' USING ERRCODE='P0001';
  END IF;
  INSERT INTO nexoss_collection_receipt_corrections(id,payment_id,old_bs,new_bs,old_usd,new_usd,reason,recorded_by_uid)
    VALUES(v_id,p.id,p.amount_bs,v_new,p.amount_usd,v_new_usd,v_reason,v_actor);
  UPDATE nexoss_collection_payments SET amount_bs=v_new,amount_usd=v_new_usd WHERE id=p.id;
  UPDATE nexoss_dispatch_followups SET status=CASE WHEN v_remaining=0 THEN 'paid' ELSE 'partial' END,updated_at=now()
    WHERE sale_id=s.id AND status IN ('open','partial','paid');
  RETURN jsonb_build_object('remaining',v_remaining,'amountUsd',v_new_usd,'duplicate',false);
END $$;`;

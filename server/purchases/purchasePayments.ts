import { getNeonSql, initDatabaseSchema, readTenantWorkspaceState } from '../db.ts';
import { roundMoney } from '../money.ts';
import type { TenantStorageContext } from '../multiempresa/companyAccess.ts';

type Sql = NonNullable<ReturnType<typeof getNeonSql>>;
export type PaymentCurrency = 'USD' | 'Bs';
export type PurchaseObligationKind = 'supplier' | 'freight';
export interface PaymentDraft {
  requestId: string;
  invoiceId: string;
  obligation: PurchaseObligationKind;
  accountId: string;
  amount: number; // Amount applied in invoice currency.
  exchangeRate: number; // BCV on payment date.
  date: string;
  reference: string;
  referenceKey: string;
}
export interface PurchaseObligation {
  invoiceId: string;
  kind: PurchaseObligationKind;
  name: string;
  taxId: string;
  document: string;
  date: string;
  currency: PaymentCurrency;
  exchangeRate: number;
  total: number;
  paid: number;
  balance: number;
}
const safeId = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const safeUuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const normalizeRef = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
const currencyOf = (value: unknown): PaymentCurrency | null => value === 'USD' ? 'USD' : ['VES','Bs'].includes(String(value)) ? 'Bs' : null;
const positiveMoney = (value: unknown, max: number, digits: number) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > max) return false;
  return Math.abs(value - Number(value.toFixed(digits))) < 1e-7;
};
export class PurchasePaymentError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
export function validatePurchasePaymentDraft(value: any): PaymentDraft {
  const { requestId, invoiceId, obligation, accountId, amount, exchangeRate, date, reference } = value || {};
  const parsedDate = typeof date === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(date) ? new Date(date+'T00:00:00Z') : null;
  const today = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  if (!safeUuid(requestId) || !safeId(invoiceId) || !safeId(accountId) || !['supplier','freight'].includes(obligation)
    || !positiveMoney(amount, 1e9, 2) || !positiveMoney(exchangeRate, 1e7, 4)
    || !parsedDate || !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0,10)!==date || date>today
    || typeof reference !== 'string' || reference.trim().length > 60 || /[\p{Cc}\p{Cf}]/u.test(reference) || !normalizeRef(reference))
    throw new PurchasePaymentError('Indica la factura, la cuenta, el importe, una fecha válida, la tasa BCV y la referencia del pago realizado.');
  return { requestId, invoiceId, obligation, accountId, amount, exchangeRate, date, reference:reference.trim(), referenceKey:normalizeRef(reference) };
}

export function payableForInvoice(invoice: any, kind: PurchaseObligationKind, paid = 0): PurchaseObligation | null {
  if (!invoice || invoice.status !== 'confirmed') return null;
  const document = typeof invoice.document === 'object' ? invoice.document : {};
  const freight = document?.landedCost;
  if (kind === 'freight' && (freight?.treatment !== 'capitalized_separate_payable' || !freight.carrier || !freight.reference)) return null;
  const currency = currencyOf(kind === 'freight' ? freight.currency : invoice.currency);
  const total = roundMoney(kind === 'freight' ? freight.amount : invoice.grand_total);
  const exchangeRate = Number(kind === 'freight' ? freight.exchangeRate : invoice.exchange_rate);
  const date = typeof invoice.issue_date === 'string' ? invoice.issue_date.slice(0,10) : new Date(invoice.issue_date).toISOString().slice(0,10);
  if (!currency || !Number.isFinite(exchangeRate) || exchangeRate<=0 || total<=0) return null;
  return {
    invoiceId: String(invoice.id), kind, name: String(kind==='freight'?freight.carrier:invoice.supplier_name),
    taxId: kind==='freight'?'':String(invoice.supplier_tax_id||''),
    document: String(kind==='freight'?freight.reference:(invoice.invoice_number||invoice.control_number||invoice.id)),
    date, currency, exchangeRate, total, paid:roundMoney(paid), balance:roundMoney(total-paid),
  };
}
export function eligiblePaymentAccount(account: any): boolean {
  return safeId(account?.id) && typeof account.nombre==='string' && account.nombre.trim().length>0 && account.nombre.length<=100
    && (account.moneda==='USD'||account.moneda==='Bs') && account.saldo!==null && account.saldo!=='' && Number.isFinite(Number(account.saldo))
    && !/cashea|punto de venta|por cobrar|cr[eé]dito|pendiente/i.test(account.nombre);
}
export function calculatePurchasePayment(obligation: PurchaseObligation, draft: PaymentDraft, account: any) {
  if (!eligiblePaymentAccount(account) || account.id!==draft.accountId) throw new PurchasePaymentError('La cuenta pagadora no está disponible.');
  if (draft.date < obligation.date) throw new PurchasePaymentError('La fecha del pago no puede ser anterior a la factura.');
  if (draft.amount > obligation.balance || obligation.balance<=0) throw new PurchasePaymentError('El pago supera el saldo pendiente. Actualiza la factura.',409);
  const accountCurrency = currencyOf(account.moneda)!;
  const actualAccountAmount = obligation.currency===accountCurrency ? draft.amount
    : roundMoney(obligation.currency==='USD'?draft.amount*draft.exchangeRate:draft.amount/draft.exchangeRate);
  const actualBs = accountCurrency==='USD'?roundMoney(actualAccountAmount*draft.exchangeRate):actualAccountAmount;
  const actualUsd = accountCurrency==='USD'?actualAccountAmount:roundMoney(actualAccountAmount/draft.exchangeRate);
  // Carrying value of a USD payable uses the invoice's historical rate. The
  // incremental difference of cumulative rounded amounts avoids cent drift.
  const carrying = (amount: number) => obligation.currency==='USD'?roundMoney(amount*obligation.exchangeRate):roundMoney(amount);
  const supplierBs = roundMoney(carrying(roundMoney(obligation.paid+draft.amount))-carrying(obligation.paid));
  const difference = roundMoney(actualBs-supplierBs);
  if (!(actualAccountAmount>0) || !(actualBs>0) || !(supplierBs>0) || actualBs>9e11 || supplierBs>9e11 || actualUsd>9e9)
    throw new PurchasePaymentError('El importe convertido o la tasa no son válidos.');
  const line = (cuenta:string,subcuenta:string,clasificacion:string,subclasificacion:string,debe:number,haber:number,partida:string) => ({
    partida,cuenta,subcuenta,clasificacion,subclasificacion,moneda:'Bs',debe,haber,
    debe_usd:roundMoney(debe/draft.exchangeRate),haber_usd:roundMoney(haber/draft.exchangeRate),venta_compra:'Pago'
  });
  const lines = [
    line(obligation.kind==='freight'?'Cuentas por Pagar':'Proveedores',obligation.name,'Pasivo corriente',obligation.kind==='freight'?'Flete de adquisición':'Cuentas por pagar',supplierBs,0,'01'),
    line(account.nombre,'','Activo corriente','Disponibilidades',0,actualBs,'02'),
    ...(difference>0?[line('Pérdida cambiaria','','Resultado financiero','Diferencia en cambio',difference,0,'01')]
      :difference<0?[line('Ganancia cambiaria','','Resultado financiero','Diferencia en cambio',0,-difference,'02')]:[])
  ];
  return { accountCurrency, actualAccountAmount, actualBs, actualUsd, supplierBs, lines,
    totalBs:Math.max(supplierBs,actualBs), isCash:/efectivo|^caja\b/i.test(account.nombre) };
}

export const PURCHASE_PAYMENT_SCHEMA = `CREATE TABLE IF NOT EXISTS purchase_invoice_payments (
  company_id VARCHAR(64) NOT NULL,
  id UUID NOT NULL,
  invoice_id VARCHAR(64) NOT NULL REFERENCES purchase_invoices(id) ON DELETE RESTRICT,
  obligation VARCHAR(16) NOT NULL CHECK(obligation IN ('supplier','freight')),
  invoice_currency VARCHAR(3) NOT NULL CHECK(invoice_currency IN ('USD','Bs')),
  invoice_amount NUMERIC(16,2) NOT NULL CHECK(invoice_amount>0),
  account_id VARCHAR(64) NOT NULL,
  account_name VARCHAR(100) NOT NULL,
  account_currency VARCHAR(3) NOT NULL CHECK(account_currency IN ('USD','Bs')),
  account_amount NUMERIC(16,2) NOT NULL CHECK(account_amount>0),
  exchange_rate NUMERIC(12,4) NOT NULL CHECK(exchange_rate>0),
  payment_date DATE NOT NULL,
  reference VARCHAR(60) NOT NULL,
  reference_key VARCHAR(60) NOT NULL,
  accounting_entry_id VARCHAR(64) NOT NULL UNIQUE REFERENCES accounting_entries(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  bank_movement_id VARCHAR(64) UNIQUE REFERENCES bank_reconciliations(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  registered_by VARCHAR(128) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(company_id,id),
  UNIQUE(company_id,account_id,reference_key)
)`;
const PAYMENT_INDEX = 'CREATE INDEX IF NOT EXISTS purchase_invoice_payments_invoice_idx ON purchase_invoice_payments(company_id,invoice_id,obligation,payment_date)';
const EXPENSE_GUARD_FUNCTION = `CREATE OR REPLACE FUNCTION nexoss_guard_purchase_payment_expense() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF regexp_replace(lower(coalesce(NEW.comprobante_ref,'')),'[^a-z0-9]','','g')<>''
 AND EXISTS(SELECT 1 FROM purchase_invoice_payments p
   WHERE p.reference_key=regexp_replace(lower(NEW.comprobante_ref),'[^a-z0-9]','','g')
   AND (lower(p.account_name)=lower(coalesce(NEW.cuenta_origen,'')) OR p.account_id=NEW.cuenta_transferencia_id))
 THEN RAISE EXCEPTION 'El comprobante ya está registrado en Pagos de compras.' USING ERRCODE='23505',CONSTRAINT='nexoss_purchase_payment_expense_unique';
 END IF;
 RETURN NEW;
END
$$`;
const EXPENSE_GUARD_TRIGGER = `CREATE TRIGGER nexoss_purchase_payment_expense_guard
 BEFORE INSERT OR UPDATE OF comprobante_ref,cuenta_origen,cuenta_transferencia_id ON expenses
 FOR EACH ROW EXECUTE FUNCTION nexoss_guard_purchase_payment_expense()`;


export const PAYMENT_LOCK_SQL = 'LOCK TABLE purchase_invoices, expenses, bank_reconciliations, accounting_entries, nexoss_workspace_state, purchase_invoice_payments IN SHARE ROW EXCLUSIVE MODE';
export const SAVE_PURCHASE_PAYMENT_SQL = `
WITH eligible AS MATERIALIZED (
 SELECT w.id FROM nexoss_workspace_state w, purchase_invoices inv
 WHERE w.id='current' AND inv.id=$2 AND inv.status='confirmed'
 AND inv.currency=$21 AND inv.grand_total=$22::numeric AND inv.exchange_rate=$23::numeric
 AND (CASE WHEN $3='freight' THEN COALESCE(inv.document->'landedCost'->>'duplicateKey','')=$24 ELSE true END)
 AND (SELECT COALESCE(sum(invoice_amount),0) FROM purchase_invoice_payments
      WHERE company_id=$1 AND invoice_id=$2 AND obligation=$3)=$4::numeric
 AND NOT EXISTS(SELECT 1 FROM purchase_invoice_payments WHERE company_id=$1 AND (id=$5::uuid OR (account_id=$6 AND reference_key=$7)))
 AND NOT EXISTS(SELECT 1 FROM expenses WHERE regexp_replace(lower(coalesce(comprobante_ref,'')),'[^a-z0-9]','','g')=$7
    AND (lower(coalesce(cuenta_origen,''))=lower($8) OR cuenta_transferencia_id=$6))
 AND NOT EXISTS(SELECT 1 FROM bank_reconciliations WHERE regexp_replace(lower(referencia),'[^a-z0-9]','','g')=$7 AND lower(banco)=lower($8))
 AND (SELECT count(*) FROM jsonb_array_elements(w.state->'accounts') a WHERE a->>'id'=$6 AND a->>'nombre'=$8
      AND a->>'moneda'=$9 AND (a->>'saldo') IS NOT NULL)=1
), updated AS (
 UPDATE nexoss_workspace_state w SET state=jsonb_set(jsonb_set(jsonb_set(w.state,
  '{accounts}', (SELECT jsonb_agg(CASE WHEN a->>'id'=$6 THEN jsonb_set(a,'{saldo}',to_jsonb(round((a->>'saldo')::numeric-$10::numeric,2))) ELSE a END ORDER BY ord)
    FROM jsonb_array_elements(w.state->'accounts') WITH ORDINALITY x(a,ord))), '{purchasePaymentsVersion}',
    to_jsonb(COALESCE((w.state->>'purchasePaymentsVersion')::bigint,0)+1)),
  '{updatedAt}',to_jsonb(clock_timestamp()::text)),updated_at=clock_timestamp()
 FROM eligible e WHERE w.id=e.id RETURNING w.id
), inserted AS (
 INSERT INTO purchase_invoice_payments(company_id,id,invoice_id,obligation,invoice_currency,invoice_amount,account_id,account_name,account_currency,
 account_amount,exchange_rate,payment_date,reference,reference_key,accounting_entry_id,bank_movement_id,registered_by)
 SELECT $1,$5::uuid,$2,$3,$11,$12,$6,$8,$9,$10,$13,$14::date,$15,$7,$16,$17,$18 FROM updated RETURNING id
), journal AS (
 INSERT INTO accounting_entries(id,fecha,numero_asiento,tipo,origen,origen_id,sujeto,rif,documento,tipo_documento,metodo_pago,tasa_dolar,total_debe,total_haber,lineas,
 libro_compra_venta,total_compras,compras_no_gravadas,compras_gravadas,porcentaje_impuesto,observaciones,updated_at)
 SELECT $16,($14||'T12:00:00-04:00')::timestamptz,$25,'pago','purchase_payment',$5,$26,$27,$28,'COMPROBANTE',$8,$13,$29,$29,$19::jsonb,
 FALSE,0,0,0,0,$30,NOW() FROM inserted RETURNING id
), bank AS (
 INSERT INTO bank_reconciliations(id,fecha,banco,tipo,referencia,descripcion,monto_bs,monto_usd,estado_conciliacion,vinculado_tipo,vinculado_id,notas,updated_at)
 SELECT $17,$14,$8,'debito_egreso',$15,$30,$31,$20,'pendiente','purchase_payment',$5,'Pago registrado; conciliación bancaria pendiente.',NOW()
 FROM inserted WHERE $17 IS NOT NULL RETURNING id
)
SELECT (SELECT count(*) FROM inserted)::int AS saved,
 1/CASE WHEN EXISTS(SELECT 1 FROM eligible) AND
   ((SELECT count(*) FROM updated)<>1 OR (SELECT count(*) FROM inserted)<>1 OR (SELECT count(*) FROM journal)<>1
     OR (SELECT count(*) FROM bank)<>CASE WHEN $17 IS NULL THEN 0 ELSE 1 END)
   THEN 0 ELSE 1 END AS guard`;

export const defaultPurchasePaymentPersistence = { getNeonSql, initDatabaseSchema, readTenantWorkspaceState };
async function openPayments(persistence = defaultPurchasePaymentPersistence): Promise<Sql> {
  const sql=persistence.getNeonSql();
  if (!sql) throw new PurchasePaymentError('No existe una conexión autorizada para esta empresa.',503);
  await persistence.initDatabaseSchema();
  await persistence.readTenantWorkspaceState();
  return sql;
}
async function prepareTable(sql:Sql) {
  const [relation]=await sql`SELECT to_regclass('purchase_invoices') IS NOT NULL AS present`;
  if (!relation?.present) return false;
  const [payments]=await sql`SELECT to_regclass('purchase_invoice_payments') IS NOT NULL AS present`;
  if (!payments?.present) {
    // Serialize first initialization; independent requests do not race DDL.
    await sql.transaction([sql.query('LOCK TABLE purchase_invoices, expenses IN SHARE ROW EXCLUSIVE MODE', []),
      sql.query(PURCHASE_PAYMENT_SCHEMA,[]),sql.query(PAYMENT_INDEX,[]),sql.query(EXPENSE_GUARD_FUNCTION,[]),
      sql.query('DROP TRIGGER IF EXISTS nexoss_purchase_payment_expense_guard ON expenses',[]),sql.query(EXPENSE_GUARD_TRIGGER,[])]);
  }
  return true;
}
const invoiceSelect = (sql:Sql,id:string) => sql`SELECT id,supplier_name,supplier_tax_id,invoice_number,control_number,issue_date::text,currency,exchange_rate,grand_total,status,document
 FROM purchase_invoices WHERE id=${id}`;
const paymentSelect = (sql:Sql,companyId:string,id:string) => sql`SELECT id,invoice_id,obligation,account_id,invoice_amount,exchange_rate,payment_date::text,reference,account_amount,account_currency,account_name,accounting_entry_id,bank_movement_id
 FROM purchase_invoice_payments WHERE company_id=${companyId} AND id=${id}::uuid`;
function replayMatches(prior:any, draft:PaymentDraft) {
  return prior && prior.invoice_id===draft.invoiceId && prior.obligation===draft.obligation && prior.account_id===draft.accountId
    && Number(prior.invoice_amount)===draft.amount && Number(prior.exchange_rate)===draft.exchangeRate
    && prior.payment_date===draft.date && prior.reference===draft.reference;
}
export async function listPurchasePayments(companyId:string, search:string, persistence=defaultPurchasePaymentPersistence) {
  const sql=await openPayments(persistence);
  const [w] = await sql`SELECT state->'accounts' AS accounts FROM nexoss_workspace_state WHERE id='current'`;
  const accounts=(Array.isArray(w?.accounts)?w.accounts:[]).filter(eligiblePaymentAccount).map((a:any)=>({id:a.id,nombre:a.nombre,moneda:a.moneda,saldo:Number(a.saldo)}));
  if (!await prepareTable(sql)) return {accounts,obligations:[],payments:[]};
  const invoices=await sql`SELECT id,supplier_name,supplier_tax_id,invoice_number,control_number,issue_date::text,currency,exchange_rate,grand_total,status,document
    FROM purchase_invoices WHERE status='confirmed' AND position(lower(${search}) IN lower(concat_ws(' ',supplier_name,invoice_number,control_number,
    document->'landedCost'->>'carrier',document->'landedCost'->>'reference')))>0 ORDER BY issue_date DESC,created_at DESC LIMIT 100`;
  const ids=invoices.map(i=>String(i.id));
  const payments=await sql`SELECT id,invoice_id,obligation,invoice_currency,invoice_amount,account_currency,account_amount,account_name,exchange_rate,payment_date::text,reference,accounting_entry_id,bank_movement_id
    FROM purchase_invoice_payments WHERE company_id=${companyId} AND invoice_id IN (SELECT value FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) ORDER BY payment_date DESC,created_at DESC`;
  const obligations=invoices.flatMap(inv=>(['supplier','freight'] as const).map(kind=>payableForInvoice(inv,kind,
    payments.filter(p=>p.invoice_id===inv.id&&p.obligation===kind).reduce((sum,p)=>roundMoney(sum+Number(p.invoice_amount)),0))).filter(Boolean));
  return {accounts,obligations,payments};
}

/** Cash-flow outflows only: independent of operating expenses and historical COGS. */
export async function summarizePurchasePayments(companyId: string, month: string, persistence = defaultPurchasePaymentPersistence) {
  if (month && !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw new PurchasePaymentError('Período inválido.');
  const sql = persistence.getNeonSql();
  if (!sql) throw new PurchasePaymentError('No existe una conexión autorizada para esta empresa.',503);
  // Reading the report must not create tables or modify production data.
  const [relation] = await sql`SELECT to_regclass('purchase_invoice_payments') IS NOT NULL AS present`;
  if (!relation?.present) return {count:0,bs:0,usd:0};
  const [totals] = await sql`SELECT count(*)::int AS count,
      COALESCE(sum(account_amount) FILTER(WHERE account_currency='Bs'),0)::text AS bs,
      COALESCE(sum(account_amount) FILTER(WHERE account_currency='USD'),0)::text AS usd
    FROM purchase_invoice_payments WHERE company_id=${companyId}
      AND (${month}='' OR to_char(payment_date,'YYYY-MM')=${month})`;
  return {count:Number(totals?.count||0),bs:Number(totals?.bs||0),usd:Number(totals?.usd||0)};
}

export async function recordPurchasePayment(tenant: Pick<TenantStorageContext,'companyId'|'uid'>, body:unknown, persistence=defaultPurchasePaymentPersistence) {
  const draft=validatePurchasePaymentDraft(body);
  const sql=await openPayments(persistence);
  if(!await prepareTable(sql))throw new PurchasePaymentError('No hay facturas de compra confirmadas.',404);
  const [prior]=await paymentSelect(sql,tenant.companyId,draft.requestId);
  if(prior) {
    if(replayMatches(prior,draft))return {saved:true,alreadySaved:true,id:draft.requestId,accountingEntryId:prior.accounting_entry_id};
    throw new PurchasePaymentError('La operación ya tiene otro registro. No se volvió a descontar.',409);
  }
  const [invoice]=await invoiceSelect(sql,draft.invoiceId);
  const [paid]=await sql`SELECT COALESCE(sum(invoice_amount),0) AS amount FROM purchase_invoice_payments
     WHERE company_id=${tenant.companyId} AND invoice_id=${draft.invoiceId} AND obligation=${draft.obligation}`;
  const obligation=payableForInvoice(invoice,draft.obligation,Number(paid?.amount||0));
  if(!obligation)throw new PurchasePaymentError('La obligación seleccionada no existe en la empresa activa.',404);
  const [w]=await sql`SELECT state->'accounts' AS accounts FROM nexoss_workspace_state WHERE id='current'`;
  const account=(Array.isArray(w?.accounts)?w.accounts:[]).find((a:any)=>a.id===draft.accountId);
  const calc=calculatePurchasePayment(obligation,draft,account);
  const journalId='pago-'+draft.requestId, bankId=calc.isCash?null:'pago-'+draft.requestId;
  const description=`Pago de ${draft.obligation==='freight'?'flete':'compra'} ${obligation.document} / ${obligation.name}. Referencia ${draft.reference}.`;
  const args=[tenant.companyId,draft.invoiceId,draft.obligation,obligation.paid,draft.requestId,draft.accountId,draft.referenceKey,account.nombre,
    calc.accountCurrency,calc.actualAccountAmount,obligation.currency,draft.amount,draft.exchangeRate,draft.date,draft.reference,journalId,bankId,tenant.uid,
    JSON.stringify(calc.lines),calc.actualUsd,invoice.currency,invoice.grand_total,invoice.exchange_rate,invoice.document?.landedCost?.duplicateKey||'',
    'PAGO-'+draft.requestId.toUpperCase(),obligation.name,obligation.taxId,obligation.document.slice(0,80),calc.totalBs,description,calc.actualBs];
  try {
    const [,rows]=await sql.transaction([sql.query(PAYMENT_LOCK_SQL,[]),sql.query(SAVE_PURCHASE_PAYMENT_SQL,args)]);
    if(rows[0]?.saved===1)return {saved:true,id:draft.requestId,accountingEntryId:journalId,accountAmount:calc.actualAccountAmount,accountCurrency:calc.accountCurrency};
  } catch(error:any) {
    if(!['23505','22012','40001','40P01'].includes(error?.code))throw error;
  }
  const [after]=await paymentSelect(sql,tenant.companyId,draft.requestId);
  if(replayMatches(after,draft))return {saved:true,alreadySaved:true,id:draft.requestId,accountingEntryId:after.accounting_entry_id};
  throw new PurchasePaymentError('No se registró el pago: el saldo o la cuenta cambió, o esa referencia existe en pagos, gastos o conciliación. Actualiza y revisa antes de intentar de nuevo.',409);
}

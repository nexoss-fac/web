import { unifiedReceptionEnabled } from './clinicReceptionScope.ts';
import type { Express, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { CLINIC_BILLING, clinicChargeLines, clinicCurrencies, clinicMinorUnits, clinicPaymentMethods } from '../../src/domain/clinicBilling.ts';
import type { getNeonSql as resolveSql } from '../db.ts';
import type { TenantAuthenticatedRequest, TenantStorageContext } from '../multiempresa/companyAccess.ts';

const admins = ['owner','admin'];
const billing = [...admins,'cashier'];
const clinical = [...admins,'doctor'];
type Sql = NonNullable<ReturnType<typeof resolveSql>>;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
const safe = (input: unknown, length: number) => typeof input === 'string' && input.length <= length
  && !/[\p{Cc}\p{Cf}]/u.test(input) ? input.trim() : '';
const currency = (input: unknown) => clinicCurrencies.find(c => c === input);

export async function initializeClinicBilling(sql: Sql) {
  await sql`CREATE TABLE IF NOT EXISTS health_billing_settings (
    company_id varchar(64) PRIMARY KEY, prefix varchar(12) NOT NULL DEFAULT 'CL',
    next_number integer NOT NULL DEFAULT 1 CHECK (next_number BETWEEN 1 AND 1000000000),
    issued_count integer NOT NULL DEFAULT 0,
    tariffs jsonb NOT NULL DEFAULT '[]'::jsonb)`;
  await sql`CREATE TABLE IF NOT EXISTS health_billing_charges (
    company_id varchar(64) NOT NULL, id uuid NOT NULL, patient_id varchar(64) NOT NULL REFERENCES health_patients(id) ON DELETE RESTRICT,
    author_id varchar(128) NOT NULL, lines jsonb NOT NULL, currency varchar(3) NOT NULL CHECK (currency IN ('USD','VES')),
    total_cents integer NOT NULL CHECK (total_cents > 0), paid_cents integer NOT NULL DEFAULT 0 CHECK (paid_cents BETWEEN 0 AND total_cents),
    created_at timestamptz NOT NULL DEFAULT now(), billed_at timestamptz, bill_number varchar(24),
    fiscal_reference varchar(65), billed_by varchar(128), bill_name varchar(185), bill_document varchar(40),
    PRIMARY KEY (company_id,id), UNIQUE (company_id,bill_number))`;
  await sql`CREATE INDEX IF NOT EXISTS health_clinic_billing_queue ON health_billing_charges (company_id, created_at DESC, id)`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS health_clinic_billing_fiscal_reference ON health_billing_charges (company_id, lower(fiscal_reference)) WHERE fiscal_reference IS NOT NULL`;
  await sql`CREATE TABLE IF NOT EXISTS health_billing_receipts (
    company_id varchar(64) NOT NULL, id uuid NOT NULL, charge_id uuid NOT NULL, amount_cents integer NOT NULL CHECK (amount_cents > 0),
    method varchar(24) NOT NULL, registered_by varchar(128) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(company_id,id), FOREIGN KEY (company_id,charge_id) REFERENCES health_billing_charges(company_id,id) ON DELETE RESTRICT)`;
  await sql`CREATE INDEX IF NOT EXISTS health_billing_receipts_charge_idx ON health_billing_receipts(company_id,charge_id,created_at)`;
  await sql`CREATE TABLE IF NOT EXISTS health_professional_fee_rules (
    company_id varchar(64) NOT NULL, user_id varchar(128) NOT NULL,
    basis text NOT NULL CHECK (basis IN ('collected','invoiced')),
    rate_bps integer NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
    updated_by varchar(128) NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (company_id,user_id))`;
  await sql`ALTER TABLE health_billing_charges ADD COLUMN IF NOT EXISTS fee_professional_uid varchar(128),
    ADD COLUMN IF NOT EXISTS fee_professional_name varchar(185),
    ADD COLUMN IF NOT EXISTS fee_basis text,
    ADD COLUMN IF NOT EXISTS fee_rate_bps integer`;
}

const day=(value:unknown)=>{
  if(typeof value!=='string'||!/^20\d\d-\d\d-\d\d$/.test(value))return null;
  const d=new Date(value+'T00:00:00Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value?d:null;
};

const isUUID = (input: unknown): input is string => typeof input === 'string'
  && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input);

export function registerClinicBillingRoutes(app: Express, deps: {getNeonSql:typeof resolveSql;initDatabaseSchema:()=>Promise<void>}) {
  const withRole = (roles: string[], handler:(req:Request,res:Response,sql:Sql,t:TenantStorageContext)=>Promise<unknown>) =>
    async (req:Request,res:Response) => {
      res.set('Cache-Control','private, no-store');
      const t = (req as TenantAuthenticatedRequest).tenant;
      if (!t?.uid || !validId(t.companyId) || t.industryTemplate !== 'health' || !roles.includes(t.role)) {
        res.status(403).json({error:'Tu rol no permite esta operación de facturación clínica.'}); return;
      }
      const sql = deps.getNeonSql();
      if (!sql) { res.status(503).json({error:'Facturación clínica no disponible.'}); return; }
      try { await deps.initDatabaseSchema(); await handler(req,res,sql,t); }
      catch(e) {
        if ((e as {code?:string})?.code === '23505') res.status(409).json({error:'Ese número externo o esa operación ya está registrada. Actualiza la lista.'});
        else res.status(503).json({error:'No se pudo completar la operación. Revisa la lista antes de reintentar.'});
      }
    };

  // Legacy records stay in their original ledger; this bridge never issues or recopies a payment.
  const legacy = (handler:Parameters<typeof withRole>[1]) => withRole(billing, async (req,res,sql,t) => {
    if (!unifiedReceptionEnabled(t)) return res.status(404).json({error:'Historial de Recepción no habilitado.'});
    return handler(req,res,sql,t);
  });
  app.get(CLINIC_BILLING + '/reception-availability',withRole(billing,async(_req,res,_sql,t)=>{
    return res.json({enabled:unifiedReceptionEnabled(t)});
  }));
  app.get(CLINIC_BILLING + '/reception-patients',legacy(async(req,res,sql,t)=>{
    const q=safe(req.query.q,120);
    if(q.length<2)return res.json({patients:[]});
    const patients=await sql`SELECT p.id,trim(concat_ws(' ',p.first_name,p.last_name)) AS name,p.national_id AS document
      FROM health_patients p
      WHERE position(lower(${q}) IN lower(concat_ws(' ',p.first_name,p.last_name,p.national_id)))>0
      AND (EXISTS(SELECT 1 FROM health_payments h WHERE h.patient_id=p.id)
        OR EXISTS(SELECT 1 FROM health_billing_charges c WHERE c.company_id=${t.companyId} AND c.patient_id=p.id AND c.billed_at IS NOT NULL))
      ORDER BY p.last_name,p.first_name,p.id LIMIT 15`;
    return res.json({patients});
  }));
  app.get(CLINIC_BILLING + '/prior-payments',legacy(async(req,res,sql)=>{
    const q = safe(req.query.q,120);
    const patientId=req.query.patientId===undefined?'':req.query.patientId;
    if(patientId!==''&&!validId(patientId))return res.status(400).json({error:'Paciente no válido.'});
    const offset = Number(req.query.offset ?? 0);
    if (!Number.isInteger(offset)||offset<0||offset>20000) return res.status(400).json({error:'Página no válida.'});
    const rows=await sql`SELECT h.id,h.invoice_number,h.status,h.method,h.currency,h.amount,h.created_at,h.paid_at,
      trim(concat_ws(' ', p.first_name,p.last_name)) AS patient_name,
      COALESCE(a.total,0) AS installments, nullif(trim(h.sale_id),'') IS NOT NULL AS linked_sale
      FROM health_payments h JOIN health_patients p ON p.id=h.patient_id
      LEFT JOIN LATERAL (SELECT sum(i.amount) AS total FROM health_payment_installments i WHERE i.payment_id=h.id) a ON true
      WHERE (${patientId}='' OR h.patient_id=${patientId})
      AND position(lower(${q}) IN lower(concat_ws(' ',p.first_name,p.last_name,h.invoice_number)))>0
      ORDER BY h.created_at DESC,h.id DESC LIMIT 31 OFFSET ${offset}`;
    return res.json({items:rows.slice(0,30),nextOffset:rows.length>30?offset+30:null});
  }));
  app.get(CLINIC_BILLING + '/prior-payments/:id/receipts',legacy(async(req,res,sql)=>{
    if(!validId(req.params.id))return res.status(400).json({error:'Cuenta no válida.'});
    const items=await sql`SELECT id,amount,method,paid_at,reference FROM health_payment_installments
      WHERE payment_id=${req.params.id} ORDER BY paid_at DESC,id DESC LIMIT 100`;
    return res.json({items});
  }));
  app.post(CLINIC_BILLING + '/prior-payments/:id/receipts',legacy(async(req,res,sql,t)=>{
    const id=req.params.id, requestId=req.body?.requestId;
    const cents=clinicMinorUnits(req.body?.amount);
    const method=clinicPaymentMethods.find(m=>m===req.body?.method);
    const ref=safe(req.body?.reference,120);
    if(!validId(id)||!isUUID(requestId)||cents===null||!method||(req.body?.reference&&!ref)
       || (['Pago móvil','Transferencia','Tarjeta'].includes(method)&&!ref))
      return res.status(400).json({error:'Completa monto, método y referencia para el pago electrónico.'});
    const amount=(cents/100).toFixed(2);
    // The second statement takes a fresh snapshot after the per-account lock.
    // Do not collect here if the legacy row points to a sales invoice.
    const [,registered]=await sql.transaction([
      sql`SELECT id FROM health_payments WHERE id=${id} FOR UPDATE`,
      sql`INSERT INTO health_payment_installments(id,payment_id,amount,method,reference,created_by)
        SELECT ${requestId},h.id,${amount}::numeric,${method},${ref||null},${t.uid}
        FROM health_payments h WHERE h.id=${id} AND h.status='pending' AND nullif(trim(h.sale_id),'') IS NULL
        AND h.amount-COALESCE((SELECT sum(i.amount) FROM health_payment_installments i WHERE i.payment_id=h.id),0)>=${amount}::numeric
        AND NOT EXISTS (SELECT 1 FROM health_payment_installments i
          WHERE i.payment_id=h.id AND ${ref}<>'' AND lower(trim(i.reference))=lower(${ref}))
        ON CONFLICT (id) DO NOTHING RETURNING id`,
    ], {isolationLevel:'ReadCommitted'});
    if (registered.length) return res.status(201).json({recorded:true});
    const [prior]=await sql`SELECT id FROM health_payment_installments WHERE id=${requestId}
      AND payment_id=${id} AND amount=${amount}::numeric AND method=${method}
      AND reference IS NOT DISTINCT FROM ${ref||null}::text AND created_by=${t.uid}`;
    return prior ? res.json({recorded:true}) : res.status(409).json({error:'La cuenta no admite el abono, ya existe la referencia o el monto supera el saldo. Actualiza el historial.'});
  }));

  app.get(CLINIC_BILLING + '/settings',withRole([...billing,'doctor'],async(_req,res,sql,t)=>{
    const [settings] = await sql`SELECT prefix,next_number,issued_count,tariffs FROM health_billing_settings WHERE company_id = ${t.companyId}`;
    return res.json({settings:settings || {prefix:'CL',next_number:1,issued_count:0,tariffs:[]}});
  }));

  app.put(CLINIC_BILLING + '/settings',withRole(admins,async(req,res,sql,t)=>{
    const prefix = safe(req.body?.prefix,12).toUpperCase();
    const next = req.body?.nextNumber;
    const input: unknown = req.body?.tariffs;
    if (!/^[A-Z0-9]{1,12}$/.test(prefix) || !Number.isInteger(next) || next < 1 || next > 999999999 || !Array.isArray(input) || input.length>80)
      return res.status(400).json({error:'Revisa el prefijo, el correlativo y la lista de tarifas.'});
    const seen = new Set<string>();
    const tariffs = [];
    for (const row of input) {
      const service = safe(row?.service,120), c = currency(row?.currency), unitCents = clinicMinorUnits(row?.price);
      if (!service || !c || unitCents === null || seen.has(c+service.toLowerCase())) return res.status(400).json({error:'Revisa los nombres y precios de las tarifas sin duplicar.'});
      seen.add(c+service.toLowerCase()); tariffs.push({service,currency:c,unitCents});
    }
    await sql`INSERT INTO health_billing_settings (company_id,prefix,next_number,tariffs)
      VALUES(${t.companyId},${prefix},${next},${JSON.stringify(tariffs)}::jsonb)
      ON CONFLICT(company_id) DO UPDATE SET tariffs=EXCLUDED.tariffs,
      prefix=CASE WHEN health_billing_settings.issued_count=0 THEN EXCLUDED.prefix ELSE health_billing_settings.prefix END,
      next_number=CASE WHEN health_billing_settings.issued_count=0 THEN EXCLUDED.next_number ELSE health_billing_settings.next_number END`;
    return res.json({saved:true});
  }));

  app.post(CLINIC_BILLING + '/patients/:patientId/quotes',withRole(clinical,async(req,res,sql,t)=>{
    const patientId=req.params.patientId, requestId=req.body?.requestId;
    const c=currency(req.body?.currency), quote=clinicChargeLines(req.body?.lines);
    if (!validId(patientId) || !isUUID(requestId) || !c || !quote) return res.status(400).json({error:'Completa los tratamientos y sus precios.'});
    const [created] = await sql`INSERT INTO health_billing_charges (company_id,id,patient_id,author_id,lines,currency,total_cents)
      SELECT ${t.companyId},${requestId}::uuid,p.id,${t.uid},${JSON.stringify(quote.lines)}::jsonb,${c},${quote.total}
      FROM health_patients p WHERE p.id=${patientId} ON CONFLICT (company_id,id) DO NOTHING RETURNING id`;
    if (!created) {
      const [prior]=await sql`SELECT id FROM health_billing_charges WHERE company_id=${t.companyId} AND id=${requestId}::uuid AND author_id=${t.uid} AND patient_id=${patientId} AND currency=${c} AND lines=${JSON.stringify(quote.lines)}::jsonb`;
      return prior ? res.json({saved:true,id:prior.id}) : res.status(409).json({error:'El presupuesto no se pudo guardar. Verifica el expediente.'});
    }
    return res.status(201).json({saved:true,id:created.id});
  }));

  app.get(CLINIC_BILLING + '/queue', withRole(billing,async(req,res,sql,t)=>{
    const issued = req.query.state === 'issued';
    const patientId=req.query.patientId===undefined?'':req.query.patientId;
    if(patientId!==''&&(!issued||!validId(patientId)||!unifiedReceptionEnabled(t)))return res.status(400).json({error:'Filtro de paciente no disponible.'});
    const search=issued&&typeof req.query.q==='string'?req.query.q.trim().slice(0,120):'';
    const balance=issued&&(req.query.balance==='open'||req.query.balance==='paid')?req.query.balance:'all';

    const offset=req.query.offset===undefined?0:Number(req.query.offset);
    if (!Number.isInteger(offset)||offset<0||offset>20000) return res.status(400).json({error:'Página no válida.'});
    const rows=await sql`SELECT c.id,CASE WHEN ${patientId}='' THEN c.lines ELSE '[]'::jsonb END AS lines,c.currency,c.total_cents,c.paid_cents,c.created_at,c.billed_at,c.bill_number,c.fiscal_reference,
      coalesce(c.bill_name,trim(concat_ws(' ',p.first_name,p.last_name))) AS patient_name,
      coalesce(c.bill_document,p.national_id) AS patient_document
      FROM health_billing_charges c JOIN health_patients p ON p.id=c.patient_id WHERE c.company_id=${t.companyId} AND (c.billed_at IS NOT NULL)=${issued}
      AND (${patientId}='' OR c.patient_id=${patientId})
      AND position(lower(${search}) IN lower(concat_ws(' ',c.bill_number,c.fiscal_reference,
        coalesce(c.bill_name,trim(concat_ws(' ',p.first_name,p.last_name))))))>0
      AND CASE ${balance} WHEN 'open' THEN c.total_cents>c.paid_cents WHEN 'paid' THEN c.total_cents<=c.paid_cents ELSE true END
      ORDER BY c.created_at DESC,c.id DESC LIMIT 31 OFFSET ${offset}`;
    return res.json({charges:rows.slice(0,30),nextOffset:rows.length>30?offset+30:null});
  }));

  // Lexx sees only collection fields, never clinical lines, medical history or IDs.
  app.get(CLINIC_BILLING + '/lexx',withRole(admins,async(req,res,sql,t)=>{
    res.set('Cache-Control','private, no-store');
    const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,120):'';
    if(q.length<2)return res.json({rows:[]});
    const rows=await sql`SELECT c.id,c.bill_number AS invoice,
      coalesce(c.bill_name,trim(concat_ws(' ',p.first_name,p.last_name))) AS customer,
      c.currency,c.paid_cents::numeric/100 AS paid,greatest(0,c.total_cents-c.paid_cents)::numeric/100 AS balance
      FROM health_billing_charges c JOIN health_patients p ON p.id=c.patient_id
      WHERE c.company_id=${t.companyId} AND c.billed_at IS NOT NULL AND c.bill_number IS NOT NULL
       AND position(lower(${q}) IN lower(concat_ws(' ',c.bill_number,c.fiscal_reference,
         coalesce(c.bill_name,trim(concat_ws(' ',p.first_name,p.last_name))))))>0
      ORDER BY c.billed_at DESC,c.id DESC LIMIT 12`;
    res.json({rows});
  }));

  app.get(CLINIC_BILLING + '/fee-professional-options',withRole(billing,async(_req,res,sql,t)=>{
    const professionals=await sql`SELECT p.user_id AS id,p.full_name AS name
      FROM health_professional_fee_rules f JOIN health_professional_profiles p
      ON p.company_id=f.company_id AND p.user_id=f.user_id WHERE f.company_id=${t.companyId}
      ORDER BY p.full_name,p.user_id`;
    return res.json({professionals});
  }));
  app.get(CLINIC_BILLING + '/professional-fees/settings',withRole(admins,async(_req,res,sql,t)=>{
    const professionals=await sql`SELECT p.user_id AS id,p.full_name AS name,r.basis,r.rate_bps
      FROM health_professional_profiles p LEFT JOIN health_professional_fee_rules r
      ON r.company_id=p.company_id AND r.user_id=p.user_id WHERE p.company_id=${t.companyId}
      ORDER BY p.full_name,p.user_id`;
    return res.json({professionals});
  }));
  app.put(CLINIC_BILLING + '/professional-fees/settings',withRole(admins,async(req,res,sql,t)=>{
    const {professionalId,basis,rateBps}=req.body??{};
    if(typeof professionalId!=='string'||!safe(professionalId,128)||!['collected','invoiced'].includes(basis)||
      !Number.isInteger(rateBps)||rateBps<0||rateBps>10000)return res.status(400).json({error:'Selecciona un profesional, una modalidad y un porcentaje de 0 a 100.'});
    const [saved]=await sql`INSERT INTO health_professional_fee_rules(company_id,user_id,basis,rate_bps,updated_by)
      SELECT company_id,user_id,${basis},${rateBps},${t.uid} FROM health_professional_profiles
      WHERE company_id=${t.companyId} AND user_id=${professionalId}
      ON CONFLICT (company_id,user_id) DO UPDATE SET basis=EXCLUDED.basis,rate_bps=EXCLUDED.rate_bps,updated_by=EXCLUDED.updated_by,updated_at=now()
      RETURNING user_id`;
    return saved?res.json({saved:true}):res.status(404).json({error:'El perfil no pertenece a esta clínica.'});
  }));
  app.get(CLINIC_BILLING + '/professional-fees/report',withRole(admins,async(req,res,sql,t)=>{
    const from=day(req.query.from),to=day(req.query.to);
    if(!from||!to||to<from||to.getTime()-from.getTime()>366*86400000)return res.status(400).json({error:'Elige un período válido de hasta un año.'});
    const rows=await sql`WITH limits AS (
      SELECT (${req.query.from}::date::timestamp AT TIME ZONE 'America/Caracas') AS start_at,
        ((${req.query.to}::date+1)::timestamp AT TIME ZONE 'America/Caracas') AS end_at
    ), detail AS (
      SELECT c.fee_professional_uid AS professional_id,c.fee_professional_name AS professional,c.currency,c.fee_basis AS basis,
        (c.billed_at>=l.start_at)::int AS issued,
        CASE WHEN c.billed_at>=l.start_at THEN c.total_cents ELSE 0 END AS invoiced,
        a.ending-a.opening AS collected,
        CASE WHEN c.fee_basis='invoiced' THEN CASE WHEN c.billed_at>=l.start_at
          THEN round(c.total_cents::numeric*c.fee_rate_bps/10000) ELSE 0 END
        ELSE round(a.ending::numeric*c.fee_rate_bps/10000)-round(a.opening::numeric*c.fee_rate_bps/10000) END AS earned
      FROM health_billing_charges c CROSS JOIN limits l
      CROSS JOIN LATERAL (SELECT coalesce(sum(r.amount_cents),0) AS ending,
        coalesce(sum(r.amount_cents) FILTER(WHERE r.created_at<l.start_at),0) AS opening
        FROM health_billing_receipts r WHERE r.company_id=c.company_id AND r.charge_id=c.id AND r.created_at<l.end_at) a
      WHERE c.company_id=${t.companyId} AND c.billed_at<l.end_at AND c.fee_professional_uid IS NOT NULL
      AND (c.billed_at>=l.start_at OR a.ending>a.opening)
    )
    SELECT professional_id,max(professional) AS professional,currency,basis,sum(issued) AS issued,
      sum(invoiced) AS invoiced,sum(collected) AS collected,sum(earned) AS earned
    FROM detail GROUP BY professional_id,currency,basis ORDER BY professional,currency,basis`;
    return res.json({rows});
  }));

  app.post(CLINIC_BILLING + '/charges/:id/issue',withRole(billing,async(req,res,sql,t)=>{
    const {id}=req.params, fiscal=safe(req.body?.fiscalReference,65);
    if (!isUUID(id) || (req.body?.fiscalReference && !fiscal)) return res.status(400).json({error:'Revisa el documento y la referencia fiscal externa.'});
    const requested=req.body?.professionalId;
    const professionalId=requested===undefined||requested===''?'':safe(requested,128);
    if(requested&&!professionalId)return res.status(400).json({error:'Profesional no válido.'});
    const [row]=await sql`WITH fee AS MATERIALIZED (
      SELECT f.user_id,p.full_name,f.basis,f.rate_bps
      FROM health_professional_fee_rules f JOIN health_professional_profiles p
        ON p.company_id=f.company_id AND p.user_id=f.user_id
      WHERE f.company_id=${t.companyId} AND f.user_id=${professionalId}
    ), pending AS MATERIALIZED (
      SELECT c.id,p.first_name,p.last_name,p.national_id FROM health_billing_charges c JOIN health_patients p ON p.id=c.patient_id
      WHERE c.company_id=${t.companyId} AND c.id=${id}::uuid AND c.billed_at IS NULL AND (${professionalId}='' OR EXISTS(SELECT 1 FROM fee)) FOR UPDATE OF c
    ), number AS (
      INSERT INTO health_billing_settings (company_id,next_number,issued_count) SELECT ${t.companyId},2,1 FROM pending
      ON CONFLICT (company_id) DO UPDATE SET next_number=health_billing_settings.next_number + 1,issued_count=health_billing_settings.issued_count+1
      RETURNING prefix,next_number-1 AS assigned
    )
    UPDATE health_billing_charges c SET billed_at=now(), billed_by=${t.uid},
      bill_number=number.prefix||'-'||lpad(number.assigned::text,greatest(6,length(number.assigned::text)),'0'),
      fiscal_reference=${fiscal||null},bill_name=trim(concat_ws(' ',pending.first_name,pending.last_name)),bill_document=pending.national_id,
      fee_professional_uid=(SELECT user_id FROM fee),fee_professional_name=(SELECT full_name FROM fee),
      fee_basis=(SELECT basis FROM fee),fee_rate_bps=(SELECT rate_bps FROM fee)
    FROM pending,number WHERE c.company_id=${t.companyId} AND c.id=pending.id RETURNING c.bill_number`;
    return row ? res.status(201).json({billNumber:row.bill_number}) : res.status(409).json({error:'Este presupuesto ya se emitió, no está disponible o el profesional no tiene configuración de honorarios.'});
  }));

  app.get(CLINIC_BILLING + '/charges/:id/receipts',withRole(billing,async(req,res,sql,t)=>{
    const {id}=req.params;
    if (!isUUID(id)) return res.status(400).json({error:'Cuenta no válida.'});
    const rows=await sql`SELECT id,amount_cents,method,created_at FROM health_billing_receipts
      WHERE company_id=${t.companyId} AND charge_id=${id}::uuid ORDER BY created_at DESC,id DESC LIMIT 100`;
    return res.json({receipts:rows});
  }));

  app.post(CLINIC_BILLING + '/charges/:id/receipts',withRole(billing,async(req,res,sql,t)=>{
    const {id}=req.params, requestId=req.body?.requestId;
    const cents=clinicMinorUnits(req.body?.amount);
    const method=clinicPaymentMethods.find(m=>m===req.body?.method);
    if (!isUUID(id) || !isUUID(requestId) || !method || cents===null) return res.status(400).json({error:'Completa el monto y la forma de pago.'});
    const [row]=await sql`WITH credited AS (
      UPDATE health_billing_charges SET paid_cents=paid_cents+${cents}
      WHERE company_id=${t.companyId} AND id=${id}::uuid AND billed_at IS NOT NULL AND total_cents-paid_cents>=${cents}
      RETURNING id,paid_cents,total_cents
    )
    INSERT INTO health_billing_receipts (company_id,id,charge_id,amount_cents,method,registered_by)
    SELECT ${t.companyId},${requestId}::uuid,id,${cents},${method},${t.uid} FROM credited RETURNING id`;
    return row ? res.status(201).json({recorded:true}) : res.status(409).json({error:'El abono supera el saldo o la cuenta no está disponible. Actualiza la lista.'});
  }));
}

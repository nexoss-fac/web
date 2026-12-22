import {registerLexxGmailRoutes} from './lexxGmailRoutes.ts';
import { commercialCreditTermDays, commercialDeliveryDates, FITGURT_DELIVERY_COMPANY_ID } from '../../src/domain/commercialDeliveryDate.ts';
import { readCollectionDeliveryProof } from './collectionDeliveryProof.ts';
import type { Express, RequestHandler } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { tenantStorageContext, type TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { sendWebPushToRoles, sendWebPushToUsers } from '../notify/webPush.ts';
import { registerCommercialCreditOverview } from './commercialCreditOverview.ts';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import { registerMakdCreditRoutes } from './makdCreditRoutes.ts';
import { registerCollectionPaymentReceiptRoutes } from './collectionPaymentReceiptRoutes.ts';
import { VAT_RETENTION_INSTALL_STATEMENTS } from '../collections/vatRetentionSql.ts';

import { isVatAgentStatus, normalizeVatAgentRif, usesIsolatedVatStorage, vatIntakeEnabled, VAT_AGENT_POLICY_SCHEMA } from '../collections/vatCompanyPolicy.ts';

const vatSchemaPromises = new WeakMap<object,Promise<void>>();
async function ensureVatSchema(sql: Sql) {
  if (!vatSchemaPromises.has(sql)) {
    const task = (async () => {
      for (const stmt of VAT_RETENTION_INSTALL_STATEMENTS) await sql.query(stmt);
    })().catch(error => { vatSchemaPromises.delete(sql); throw error; });
    vatSchemaPromises.set(sql,task);
  }
  await vatSchemaPromises.get(sql);
}
async function useCompanyVatLedger(sql: Sql, context: ReturnType<typeof tenant>) {
  if (!usesIsolatedVatStorage(context)) return false;
  if (vatIntakeEnabled(context)) { await ensureVatSchema(sql); return true; }
  // Disabling new uploads must never remove captured credits from collections.
  const [row] = await sql`SELECT to_regprocedure('public.nexoss_receivable_parts(text,jsonb)') IS NOT NULL AS installed`;
  return row?.installed === true;
}


type Sql = any;
type SaleRow = { id: string; numero_factura: string; cliente_nombre: string; cliente_apellido: string; cliente_rif: string | null; cliente_telefono: string | null; condicion_pago: string; plazo_credito_dias?: unknown; total_usd: string | number; pagos: unknown; estado: string | null };

const reminderTimers = new Map<string, ReturnType<typeof setInterval>>();

async function ensureCollectionsSchema(sql: Sql) {
  await sql`CREATE TABLE IF NOT EXISTS nexoss_customer_addresses (client_document TEXT PRIMARY KEY, client_address TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
  await sql`CREATE TABLE IF NOT EXISTS nexoss_client_collection_assignments (
    client_document TEXT PRIMARY KEY,
    client_name TEXT NOT NULL DEFAULT '',
    client_address TEXT NOT NULL DEFAULT '',
    collector_uid TEXT NOT NULL,
    assigned_by_uid TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`;
  await sql`ALTER TABLE nexoss_client_collection_assignments ADD COLUMN IF NOT EXISTS client_address TEXT NOT NULL DEFAULT ''`;
  await sql`CREATE INDEX IF NOT EXISTS nexoss_collection_assignments_collector_idx ON nexoss_client_collection_assignments (collector_uid)`;
  await sql`CREATE TABLE IF NOT EXISTS nexoss_dispatch_followups (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL UNIQUE,
    invoice_number TEXT NOT NULL,
    client_document TEXT NOT NULL,
    client_name TEXT NOT NULL,
    collector_uid TEXT NOT NULL,
    dispatched_at TIMESTAMPTZ NOT NULL,
    due_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'paid', 'cancelled')),
    reminder_10_sent_at TIMESTAMPTZ,
    reminder_due_sent_at TIMESTAMPTZ,
    reminder_overdue_sent_at TIMESTAMPTZ,
    visit_due_at TIMESTAMPTZ NOT NULL,
    visit_completed_at TIMESTAMPTZ,
    visit_completed_by_uid TEXT,
    visit_note TEXT NOT NULL DEFAULT '',
    visit_reminder_sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`;
  await sql`ALTER TABLE nexoss_dispatch_followups ADD COLUMN IF NOT EXISTS visit_completed_by_uid TEXT`;
  await sql`ALTER TABLE nexoss_dispatch_followups ADD COLUMN IF NOT EXISTS client_address TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE nexoss_dispatch_followups ADD COLUMN IF NOT EXISTS client_phone TEXT NOT NULL DEFAULT ''`;
  await sql`CREATE INDEX IF NOT EXISTS nexoss_dispatch_followups_due_idx ON nexoss_dispatch_followups (status, due_at)`;
  await sql`CREATE INDEX IF NOT EXISTS nexoss_dispatch_followups_collector_idx ON nexoss_dispatch_followups (collector_uid, status)`;
  await sql`CREATE TABLE IF NOT EXISTS nexoss_collection_payments (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL,
    amount_usd NUMERIC(14,2) NOT NULL CHECK (amount_usd > 0),
    amount_bs NUMERIC(18,2) NOT NULL DEFAULT 0,
    exchange_rate NUMERIC(14,4) NOT NULL DEFAULT 1,
    method TEXT NOT NULL,
    reference TEXT NOT NULL DEFAULT '',
    paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    recorded_by_uid TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`;
  await sql`CREATE INDEX IF NOT EXISTS nexoss_collection_payments_sale_idx ON nexoss_collection_payments (sale_id, paid_at)`;
}

async function ensureCollectionDeliveryProofSchema(sql: Sql) {
  await sql`CREATE TABLE IF NOT EXISTS nexoss_collection_delivery_proofs (
    company_id TEXT NOT NULL, sale_id TEXT NOT NULL REFERENCES nexoss_dispatch_followups(sale_id) ON DELETE RESTRICT,
    mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','application/pdf')),
    content BYTEA NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 5242880),
    sha256 TEXT NOT NULL, received_by_uid TEXT NOT NULL, uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (company_id, sale_id)
  )`;
}

function documentKey(value: unknown): string {
  return String(value || '').normalize('NFKC').trim().toUpperCase().replace(/[.\s-]/g, '').slice(0, 40);
}
function displayName(sale: SaleRow): string {
  return [sale.cliente_nombre, sale.cliente_apellido].filter(Boolean).join(' ').trim() || 'Cliente sin nombre';
}
function initialPaid(pagos: unknown): number {
  let parsed = pagos;
  if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch { parsed = []; } }
  if (!Array.isArray(parsed)) return 0;
  return parsed.reduce((sum: number, item: any) => sum + Math.max(0, Number(item?.monto_equivalente_usd ?? item?.monto_usd ?? 0) || 0), 0);
}
function tenant(req: any) { return (req as TenantAuthenticatedRequest).tenant || tenantStorageContext.getStore(); }

async function currentBalance(sql: Sql, sale: SaleRow, withVat = false) {
  if (withVat) {
    const [parts] = await sql`SELECT * FROM nexoss_receivable_parts(${sale.id},${JSON.stringify(sale.pagos || [])}::jsonb)`;
    const total=Number(sale.total_usd)||0, paid=Number(parts?.cash_usd)||0, retained=Number(parts?.vat_usd)||0;
    return {total,paid,retained,retainedBs:parts?.vat_bs??null,balance:Math.max(0,Number((total-paid-retained).toFixed(2)))};
  }
  const [rows] = await Promise.all([sql`SELECT COALESCE(SUM(amount_usd), 0)::numeric AS collected FROM nexoss_collection_payments WHERE sale_id = ${sale.id}`]);
  const total = Number(sale.total_usd) || 0;
  const paid = initialPaid(sale.pagos) + Number(rows?.[0]?.collected || 0);
  return { total, paid, balance: Math.max(0, Number((total - paid).toFixed(2))) };
}

async function processReminders(sql: Sql) {
  await ensureCollectionsSchema(sql);
  const now = new Date();
  const rows = await sql`SELECT * FROM nexoss_dispatch_followups
    WHERE (
      (status IN ('open', 'partial') AND (
        (reminder_10_sent_at IS NULL AND due_at <= NOW() + INTERVAL '5 days' AND due_at > NOW())
        OR (reminder_due_sent_at IS NULL AND due_at <= NOW() AND due_at > NOW() - INTERVAL '1 day')
        OR (reminder_overdue_sent_at IS NULL AND due_at <= NOW() - INTERVAL '1 day')
      ))
      OR (visit_completed_at IS NULL AND visit_reminder_sent_at IS NULL AND visit_due_at <= NOW())
    )
    ORDER BY due_at ASC LIMIT 100`;
  for (const row of rows as any[]) {
    const due = new Date(row.due_at);
    let field = '';
    let title = '';
    let body = '';
    let tag = '';
    if (!row.reminder_10_sent_at && due > now && due.getTime() - now.getTime() <= 5 * 86400000) {
      field = 'reminder_10_sent_at'; title = 'Cobranza · Próximo vencimiento';
      body = `Factura ${row.invoice_number} de ${row.client_name}: vence en 5 días.`; tag = `collection-10-${row.sale_id}`;
    } else if (!row.reminder_due_sent_at && due <= now && due.getTime() > now.getTime() - 86400000) {
      field = 'reminder_due_sent_at'; title = 'Cobranza · Vence hoy';
      body = `Factura ${row.invoice_number} de ${row.client_name}: requiere gestión de cobro.`; tag = `collection-due-${row.sale_id}`;
    } else if (!row.reminder_overdue_sent_at && due <= now && due.getTime() <= now.getTime() - 86400000) {
      field = 'reminder_overdue_sent_at'; title = 'Cobranza · Factura vencida';
      body = `Factura ${row.invoice_number} de ${row.client_name}: está vencida. Revisa el saldo pendiente.`; tag = `collection-overdue-${row.sale_id}`;
    } else if (!row.visit_completed_at && !row.visit_reminder_sent_at && new Date(row.visit_due_at) <= now) {
      field = 'visit_reminder_sent_at'; title = 'Macizo · Visita de anaqueles';
      body = `Corresponde revisar los anaqueles de ${row.client_name} (factura ${row.invoice_number}).`; tag = `shelf-visit-${row.sale_id}`;
    }
    if (!field) continue;
    let claimed: any[] = [];
    if (field === 'reminder_10_sent_at') claimed = await sql`UPDATE nexoss_dispatch_followups SET reminder_10_sent_at = NOW(), updated_at = NOW() WHERE id = ${row.id} AND reminder_10_sent_at IS NULL RETURNING id`;
    else if (field === 'reminder_due_sent_at') claimed = await sql`UPDATE nexoss_dispatch_followups SET reminder_due_sent_at = NOW(), updated_at = NOW() WHERE id = ${row.id} AND reminder_due_sent_at IS NULL RETURNING id`;
    else if (field === 'reminder_overdue_sent_at') claimed = await sql`UPDATE nexoss_dispatch_followups SET reminder_overdue_sent_at = NOW(), updated_at = NOW() WHERE id = ${row.id} AND reminder_overdue_sent_at IS NULL RETURNING id`;
    else if (field === 'visit_reminder_sent_at') claimed = await sql`UPDATE nexoss_dispatch_followups SET visit_reminder_sent_at = NOW(), updated_at = NOW() WHERE id = ${row.id} AND visit_reminder_sent_at IS NULL RETURNING id`;
    if (!claimed.length) continue;
    const admins = await sendWebPushToRoles(sql, ['owner', 'admin'], { title, body, url: '/?tab=admin', tag });
    let collector = 0;
    if (field !== 'visit_reminder_sent_at') collector = await sendWebPushToUsers(sql, [row.collector_uid], { title, body, url: '/?tab=collections', tag });
    if (admins + collector === 0) {
      if (field === 'reminder_10_sent_at') await sql`UPDATE nexoss_dispatch_followups SET reminder_10_sent_at = NULL WHERE id = ${row.id}`;
      else if (field === 'reminder_due_sent_at') await sql`UPDATE nexoss_dispatch_followups SET reminder_due_sent_at = NULL WHERE id = ${row.id}`;
      else if (field === 'reminder_overdue_sent_at') await sql`UPDATE nexoss_dispatch_followups SET reminder_overdue_sent_at = NULL WHERE id = ${row.id}`;
      else if (field === 'visit_reminder_sent_at') await sql`UPDATE nexoss_dispatch_followups SET visit_reminder_sent_at = NULL WHERE id = ${row.id}`;
    }
  }
}

function armReminderScheduler(context: any, sql: Sql) {
  if (!context?.companyId || reminderTimers.has(context.companyId)) return;
  const run = () => {
    void processReminders(sql).catch((error) => console.warn('[Cobranza] No se pudieron procesar recordatorios:', error instanceof Error ? error.message : 'error'));
  };
  run();
  const timer = setInterval(run, 15 * 60 * 1000);
  timer.unref?.();
  reminderTimers.set(context.companyId, timer);
}

export interface CollectionsRouteDeps {
  getNeonSql: () => Sql;
  adminOnly: RequestHandler;
  isActiveCollector: (companyId: string, uid: string, actorUid: string) => Promise<boolean>;
}

export function registerCollectionsRoutes(app: Express, deps: CollectionsRouteDeps) {
  const { getNeonSql, adminOnly, isActiveCollector } = deps;
  registerCommercialCreditOverview(app,getNeonSql);
  registerLexxGmailRoutes(app,{getNeonSql});
  // Authorized pilot: use the immutable MAKD Shop tenant ID, not display name or storefront settings.
  registerMakdCreditRoutes(app,{getNeonSql,companyId:()=>MAKD_CREDIT_COMPANY_ID});
  registerCollectionPaymentReceiptRoutes(app,{getNeonSql,adminOnly,ensureLedger:async sql=>{await ensureCollectionsSchema(sql);await ensureVatSchema(sql);}});

  // The invoice form remembers what the business confirmed, not a tax determination.
  // This route never writes an invoice, a collection payment or a retention.
  const agentPolicy = async (req:any,res:any) => {
    const context=tenant(req);
    if(!context||!['owner','admin','cashier'].includes(context.role)) return res.status(403).json({error:'No puedes configurar datos fiscales de este cliente.'});
    if(!vatIntakeEnabled(context)) return res.json({enabled:false});
    const rif=normalizeVatAgentRif(req.query.rif);
    if(!rif) return res.status(400).json({error:'El RIF debe estar completo.'});
    const status=req.body?.status;
    if(req.method==='PUT'&&!isVatAgentStatus(status)) return res.status(400).json({error:'Selecciona una opción de agente de retención.'});
    const sql=getNeonSql();
    if(!sql) return res.status(503).json({error:'No se pudo consultar la ficha del cliente.'});
    try{
      if(req.method==='PUT') {
        await sql.query(VAT_AGENT_POLICY_SCHEMA);
        await sql`INSERT INTO nexoss_customer_vat_agent_policy(company_id,rif,status,recorded_by_uid)
          VALUES (${context.companyId}::uuid,${rif},${status},${context.uid})
          ON CONFLICT(company_id,rif) DO UPDATE SET status=EXCLUDED.status,
            recorded_by_uid=EXCLUDED.recorded_by_uid,updated_at=now()`;
        return res.json({enabled:true,status});
      }
      const [schema]=await sql`SELECT to_regclass('public.nexoss_customer_vat_agent_policy') IS NOT NULL AS installed`;
      if(schema?.installed!==true) return res.json({enabled:true,status:'unconfirmed'});
      const [row]=await sql`SELECT status FROM nexoss_customer_vat_agent_policy
        WHERE company_id=${context.companyId}::uuid AND rif=${rif}`;
      return res.json({enabled:true,status:row?.status||'unconfirmed'});
    }catch{return res.status(503).json({error:'No se pudo guardar o consultar la condición de agente de retención.'});}
  };
  app.get('/api/pos/vat-agent',agentPolicy);
  app.put('/api/pos/vat-agent',agentPolicy);

  app.get('/api/collections/vat-retentions/availability', adminOnly, (req,res) => {
    return res.json({enabled:vatIntakeEnabled(tenant(req))});
  });

  app.get('/api/collections/vat-retentions/invoices', adminOnly, async (req,res) => {
    const context=tenant(req),sql=getNeonSql();
    if (!vatIntakeEnabled(context) || !sql) return res.status(404).json({error:'Registro no disponible.'});
    const needle=String(req.query.q||'').trim().slice(0,80).toUpperCase();
    const invoice=String(req.query.invoice||'').trim().toUpperCase();
    const rif=normalizeVatAgentRif(req.query.rif);
    if((invoice||req.query.rif)&&(!/^[A-Z0-9][A-Z0-9./-]{0,58}$/.test(invoice)||!rif))
      return res.status(400).json({error:'Indica el número y RIF para comparar.'});
    try {
      if(invoice&&rif) {
        const data=await sql`SELECT id, trim(numero_factura) AS invoice, cliente_rif AS rif,
          trim(concat_ws(' ', cliente_nombre, cliente_apellido)) AS label, round(total_bs,2)::text AS "totalBs"
          FROM sales_transactions
          WHERE (upper(trim(numero_factura))=${invoice} OR
            (${invoice} ~ '^[0-9]+$' AND ltrim(substring(numero_factura from '[0-9]+$'),'0')=ltrim(${invoice},'0')))
          AND regexp_replace(upper(COALESCE(cliente_rif,'')),'[^A-Z0-9]','','g')=${rif}
          LIMIT 2`;
        return res.json({data});
      }
      const data=await sql`SELECT id, trim(numero_factura) AS invoice, cliente_rif AS rif,
        trim(concat_ws(' ', cliente_nombre, cliente_apellido)) AS label, round(total_bs,2)::text AS "totalBs"
        FROM sales_transactions WHERE COALESCE(estado,'completada')<>'anulada'
          AND COALESCE(aplica_iva,false) AND COALESCE(iva_monto_usd,0)>0
          AND COALESCE(trim(cliente_rif),'')<>''
          AND POSITION(${needle} IN upper(concat_ws(' ',numero_factura,cliente_rif,cliente_nombre,cliente_apellido)))>0
        ORDER BY fecha DESC LIMIT 50`;
      return res.json({data});
    } catch {return res.status(503).json({error:'No se pudieron buscar facturas registradas.'});}
  });

  app.get('/api/collections/vat-retentions', adminOnly, async (req,res) => {
    const context=tenant(req), sql=getNeonSql();
    if (!usesIsolatedVatStorage(context) || !sql) return res.status(404).json({error:'Registro no disponible.'});
    const invoice=String(req.query.invoice||'').trim().toUpperCase().slice(0,59);
    const saleId=String(req.query.saleId||'').trim().slice(0,100);
    try {
      if (!await useCompanyVatLedger(sql,context)) return res.json({data:[]});
      const data=await sql`SELECT r.id,s.numero_factura AS invoice,r.certificate_no AS certificate,
        r.issued_on::text AS "issuedOn",r.amount_bs AS "amountBs"
        FROM nexoss_vat_retentions_received r JOIN sales_transactions s ON s.id=r.sale_id
        WHERE (${saleId}='' OR s.id=${saleId}) AND (${invoice}='' OR upper(trim(s.numero_factura))=${invoice})
        ORDER BY r.recorded_at DESC LIMIT 30`;
      return res.json({data});
    } catch { return res.status(503).json({error:'No se pudo cargar el archivo privado de retenciones.'}); }
  });

  app.post('/api/collections/vat-retentions', adminOnly, async (req,res) => {
    const context=tenant(req);
    if (!context || !vatIntakeEnabled(context)) return res.status(404).json({error:'La carga de retenciones no está activa.'});
    const sql=getNeonSql();
    if (!sql) return res.status(503).json({error:'Base de datos no disponible.'});
    const invoice=String(req.body?.invoice||'').trim().toUpperCase();
    const rif=String(req.body?.rif||'').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
    const certificate=String(req.body?.certificate||'').trim().toUpperCase();
    const issuedOn=String(req.body?.issuedOn||'').trim();
    const amountBs=String(req.body?.amountBs||'').trim().replace(',','.');
    const invoiceTotalBs=String(req.body?.invoiceTotalBs||'').trim().replace(',','.');
    const pdf64=typeof req.body?.pdf==='string'?req.body.pdf.replace(/^data:application\/pdf;base64,/, ''):'';
    if (!/^[A-Z0-9][A-Z0-9./-]{0,58}$/.test(invoice) || !/^[VEJGPC]\d{5,15}$/.test(rif) ||
        !/^[A-Z0-9][A-Z0-9./-]{0,79}$/.test(certificate) || !/^20\d\d-\d\d-\d\d$/.test(issuedOn) ||
        !Number.isFinite(Date.parse(issuedOn)) || new Date(issuedOn).toISOString().slice(0,10)!==issuedOn ||
        !/^\d{1,12}(?:\.\d{1,2})?$/.test(amountBs) || Number(amountBs)<=0 ||
        !/^\d{1,12}(?:\.\d{1,2})?$/.test(invoiceTotalBs) || Number(invoiceTotalBs)<=0 ||
        !pdf64 || pdf64.length>6990508 || pdf64.length%4!==0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(pdf64)) {
      return res.status(400).json({error:'Revisa los datos y adjunta el PDF original (hasta 5 MB).'});
    }
    const pdf=Buffer.from(pdf64,'base64');
    if (pdf.length>5242880 || pdf.toString('ascii',0,5)!=='%PDF-') return res.status(400).json({error:'El comprobante debe ser un PDF válido de hasta 5 MB.'});
    try {
      await ensureCollectionsSchema(sql);
      await ensureVatSchema(sql);
      const digest=createHash('sha256').update(pdf).digest('hex');
      const [row]=await sql`SELECT nexoss_receive_vat_retention(${randomUUID()}::uuid,${invoice},${rif},${certificate},
        ${issuedOn}::date,${amountBs}::numeric,${invoiceTotalBs}::numeric,${pdf64},${digest},${context.uid}) AS result`;
      return res.status(row?.result?.duplicate?200:201).json(row.result);
    } catch (error) {
      if ((error as {code?:string})?.code==='P0001') return res.status(409).json({error:(error as Error).message});
      return res.status(503).json({error:'No se confirmó la retención. Puedes reintentar sin duplicarla.'});
    }
  });

  app.get('/api/collections/vat-retentions/:id/pdf', adminOnly, async (req,res) => {
    const context=tenant(req);
    if (!usesIsolatedVatStorage(context)) return res.status(404).end();
    const id=String(req.params.id||'');
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return res.status(404).end();
    const sql=getNeonSql();
    if (!sql) return res.status(503).end();
    try {
      if (!await useCompanyVatLedger(sql,context)) return res.status(404).end();
      const [row]=await sql`SELECT encode(pdf,'base64') AS content FROM nexoss_vat_retentions_received WHERE id=${id}::uuid`;
      if (!row?.content) return res.status(404).end();
      res.set('Cache-Control','private, no-store');
      res.set('X-Content-Type-Options','nosniff');
      return res.type('application/pdf').attachment('comprobante-retencion-iva.pdf').send(Buffer.from(row.content,'base64'));
    } catch { return res.status(503).end(); }
  });

  app.get('/api/collections/eligible-sales', adminOnly, async (_req, res) => {
    const sql = getNeonSql(); if (!sql) return res.status(503).json({ error: 'Base de datos de empresa no disponible.' });
    try {
      await ensureCollectionsSchema(sql);
      const rows = await sql`SELECT s.id, s.numero_factura, s.cliente_nombre, s.cliente_apellido, s.cliente_rif, s.total_usd, s.fecha,
        to_jsonb(s)->'plazo_credito_dias' AS plazo_credito_dias
        FROM sales_transactions s
        LEFT JOIN nexoss_dispatch_followups f ON f.sale_id = s.id
        WHERE s.condicion_pago = 'credito' AND COALESCE(s.estado,'completada') <> 'anulada' AND f.sale_id IS NULL
        ORDER BY s.fecha DESC LIMIT 200`;
      return res.json({ sales: rows });
    } catch { return res.status(503).json({ error: 'No se pudieron cargar las facturas pendientes de despacho.' }); }
  });

  app.get('/api/collections/clients', adminOnly, async (_req, res) => {
    const sql = getNeonSql(); if (!sql) return res.status(503).json({ error: 'Base de datos de empresa no disponible.' });
    try {
      await ensureCollectionsSchema(sql);
      const rows = await sql`SELECT cliente_rif AS document, MAX(TRIM(CONCAT(COALESCE(cliente_nombre,''), ' ', COALESCE(cliente_apellido,'')))) AS name,
        MAX(cliente_telefono) AS phone, COALESCE(MAX(a.client_address), MAX(cliente_direccion), '') AS address, COUNT(*)::int AS invoices
        FROM sales_transactions s LEFT JOIN nexoss_customer_addresses a ON a.client_document = regexp_replace(upper(trim(s.cliente_rif)), '[.\\s-]', '', 'g') WHERE COALESCE(s.cliente_rif,'') <> '' AND COALESCE(s.estado,'completada') <> 'anulada'
        GROUP BY s.cliente_rif ORDER BY name`;
      const assignments = await sql`SELECT client_document, collector_uid, client_address FROM nexoss_client_collection_assignments`;
      const byDocument = new Map((assignments as any[]).map((a) => [a.client_document, a.collector_uid]));
      return res.json({ clients: (rows as any[]).map((row) => ({ ...row, collectorUid: byDocument.get(documentKey(row.document)) || '', address: (assignments as any[]).find((a) => a.client_document === documentKey(row.document))?.client_address || row.address || '' })) });
    } catch (error) { return res.status(503).json({ error: 'No se pudo cargar la cartera de clientes.' }); }
  });

  app.put('/api/collections/clients/:document/address', adminOnly, async (req, res) => {
    const sql = getNeonSql(); const document = documentKey(req.params.document);
    const address = String(req.body?.address || '').trim().slice(0, 500);
    if (!sql || !document) return res.status(400).json({ error: 'Cliente inválido.' });
    try {
      await ensureCollectionsSchema(sql);
      await sql`INSERT INTO nexoss_customer_addresses (client_document, client_address) VALUES (${document}, ${address})
        ON CONFLICT (client_document) DO UPDATE SET client_address = EXCLUDED.client_address, updated_at = NOW()`;
      await sql`UPDATE nexoss_client_collection_assignments SET client_address = ${address}, updated_at = NOW() WHERE client_document = ${document}`;
      await sql`UPDATE nexoss_dispatch_followups SET client_address = ${address}, updated_at = NOW() WHERE client_document = ${document}`;
      return res.json({ saved: true });
    } catch { return res.status(503).json({ error: 'No se pudo guardar la dirección.' }); }
  });

  app.get('/api/collections/assignments', async (req, res) => {
    const context = tenant(req); const sql = getNeonSql();
    if (!context || !sql) return res.status(503).json({ error: 'Base de datos de empresa no disponible.' });
    try {
      await ensureCollectionsSchema(sql);
      const rows = context.role === 'collector'
        ? await sql`SELECT * FROM nexoss_client_collection_assignments WHERE collector_uid = ${context.platformUserId} ORDER BY client_name`
        : await sql`SELECT * FROM nexoss_client_collection_assignments ORDER BY client_name`;
      return res.json({ assignments: rows });
    } catch (error) { console.error('[Cobranza] Error cargando asignaciones:', { companyId: context.companyId, uid: context.uid, role: context.role, message: error instanceof Error ? error.message : String(error) }); return res.status(503).json({ error: 'No se pudieron cargar las asignaciones.' }); }
  });

  app.put('/api/collections/assignments/:document', adminOnly, async (req, res) => {
    const context = tenant(req); const sql = getNeonSql();
    const document = documentKey(req.params.document); const collectorUid = String(req.body?.collectorUid || '').trim();
    const clientName = String(req.body?.clientName || '').trim().slice(0, 180);
    const clientAddress = String(req.body?.clientAddress || '').trim().slice(0, 500);
    if (!context || !sql || !document || !collectorUid) return res.status(400).json({ error: 'Selecciona un cliente y un cobrador.' });
    try {
      if (!await isActiveCollector(context.companyId, collectorUid, context.uid)) return res.status(400).json({ error: 'El usuario seleccionado no es cobrador activo de esta empresa.' });
      await ensureCollectionsSchema(sql);
      await sql`INSERT INTO nexoss_client_collection_assignments (client_document, client_name, client_address, collector_uid, assigned_by_uid)
        VALUES (${document}, ${clientName}, ${clientAddress}, ${collectorUid}, ${context.uid})
        ON CONFLICT (client_document) DO UPDATE SET client_name = EXCLUDED.client_name, client_address = EXCLUDED.client_address, collector_uid = EXCLUDED.collector_uid, assigned_by_uid = EXCLUDED.assigned_by_uid, updated_at = NOW()`;
      // Keep already-dispatched invoices aligned with the client's current collector.
      // This updates ownership only; payment history, due dates and dispatch history remain untouched.
      await sql`UPDATE nexoss_dispatch_followups SET collector_uid = ${collectorUid}, updated_at = NOW()
        WHERE client_document = ${document} AND status IN ('open', 'partial')`;
      return res.json({ saved: true });
    } catch { return res.status(503).json({ error: 'No se pudo guardar la asignación.' }); }
  });

  app.delete('/api/collections/assignments/:document', adminOnly, async (req, res) => {
    const sql = getNeonSql(); if (!sql) return res.status(503).json({ error: 'Base de datos no disponible.' });
    try { await ensureCollectionsSchema(sql); await sql`DELETE FROM nexoss_client_collection_assignments WHERE client_document = ${documentKey(req.params.document)}`; return res.json({ removed: true }); }
    catch { return res.status(503).json({ error: 'No se pudo retirar la asignación.' }); }
  });

  app.post('/api/collections/dispatch', adminOnly, async (req, res) => {
    const context = tenant(req); const sql = getNeonSql(); const saleId = String(req.body?.saleId || '').trim();
    if (!context || !sql || !saleId) return res.status(400).json({ error: 'Indica la factura que se despachó.' });
    try {
      await ensureCollectionsSchema(sql);
      const sales = await sql`SELECT id, numero_factura, cliente_nombre, cliente_apellido, cliente_rif, cliente_telefono, condicion_pago, total_usd, pagos, estado,
        to_jsonb(sales_transactions)->'plazo_credito_dias' AS plazo_credito_dias
        FROM sales_transactions WHERE id = ${saleId} LIMIT 1`;
      const sale = sales[0] as SaleRow | undefined;
      if (!sale || sale.condicion_pago !== 'credito' || sale.estado === 'anulada') return res.status(404).json({ error: 'No se encontró una factura a crédito válida.' });
      const document = documentKey(sale.cliente_rif);
      const balance = await currentBalance(sql, sale, await useCompanyVatLedger(sql,context));
      if (balance.balance <= 0.01) return res.status(409).json({ error: 'La factura no tiene saldo pendiente y no requiere cobranza.' });
      const assignment = await sql`SELECT collector_uid FROM nexoss_client_collection_assignments WHERE client_document = ${document} LIMIT 1`;
      if (!assignment[0]?.collector_uid) return res.status(409).json({ error: 'Asigna primero un cobrador a este cliente.' });
      const dispatchedAt = new Date();
      const term = commercialCreditTermDays(context.companyId, sale.plazo_credito_dias);
      const dueAt = new Date(dispatchedAt.getTime() + term * 86400000);
      const visitDueAt = new Date(dispatchedAt.getTime() + 3 * 86400000);
      await sql`INSERT INTO nexoss_dispatch_followups
        (id, sale_id, invoice_number, client_document, client_name, client_address, client_phone, collector_uid, dispatched_at, due_at, visit_due_at)
        VALUES (${randomUUID()}, ${sale.id}, ${sale.numero_factura}, ${document}, ${displayName(sale)}, COALESCE((SELECT client_address FROM nexoss_customer_addresses WHERE client_document = ${document}), (SELECT client_address FROM nexoss_client_collection_assignments WHERE client_document = ${document}), ''), ${sale.cliente_telefono || ''}, ${assignment[0].collector_uid}, ${dispatchedAt.toISOString()}, ${dueAt.toISOString()}, ${visitDueAt.toISOString()})
        ON CONFLICT (sale_id) DO UPDATE SET collector_uid = EXCLUDED.collector_uid, updated_at = NOW()`;
      await sendWebPushToRoles(sql, ['owner', 'admin'], { title: 'Macizo · Despacho a crédito', body: `Factura ${sale.numero_factura} despachada. Cobro en ${term} días y visita de anaqueles programada.`, url: '/?tab=collections', tag: `dispatch-${sale.id}` });
      await sendWebPushToUsers(sql, [assignment[0].collector_uid], { title: 'Macizo · Nueva cobranza asignada', body: `Cliente ${displayName(sale)} · Factura ${sale.numero_factura}. Vence en ${term} días.`, url: '/?tab=collections', tag: `dispatch-${sale.id}` });
      armReminderScheduler(context, sql);
      return res.status(201).json({ saved: true, dispatchedAt: dispatchedAt.toISOString(), dueAt: dueAt.toISOString(), visitDueAt: visitDueAt.toISOString() });
    } catch (error) { return res.status(503).json({ error: 'No se pudo registrar el despacho y su seguimiento.' }); }
  });

  app.post('/api/collections/register-delivery', adminOnly, async (req, res) => {
    const context = tenant(req); const sql = getNeonSql(); const saleId = String(req.body?.saleId || '').trim();
    if (!context || !sql || !saleId) return res.status(400).json({ error: 'Indica la factura que se entregó.' });
    if (!context.connectionString || context.companyId !== FITGURT_DELIVERY_COMPANY_ID || req.get('X-Company-Id') !== context.companyId) return res.status(409).json({error:'La empresa activa cambió. Vuelve a abrir el formulario.'});
    if (!commercialDeliveryDates(req.body?.deliveryDate)) return res.status(400).json({error:'Indica una fecha real de entrega válida y no futura.'});
    const proof = req.body?.deliveryProof === undefined ? null : readCollectionDeliveryProof(req.body.deliveryProof);
    if (req.body?.deliveryProof !== undefined && !proof) return res.status(400).json({error:'Adjunta una foto JPG o PNG, o un PDF válido de hasta 5 MB, junto con la fecha de entrega.'});
    try {
      await ensureCollectionsSchema(sql);
      if (proof) await ensureCollectionDeliveryProofSchema(sql);
      const sales = await sql`SELECT id, numero_factura, cliente_nombre, cliente_apellido, cliente_rif, cliente_telefono, condicion_pago, total_usd, pagos, estado,
        to_jsonb(sales_transactions)->'plazo_credito_dias' AS plazo_credito_dias
        FROM sales_transactions WHERE id = ${saleId} LIMIT 1`;
      const sale = sales[0] as SaleRow | undefined;
      if (!sale || sale.condicion_pago !== 'credito' || sale.estado === 'anulada') return res.status(404).json({ error: 'No se encontró una factura a crédito válida.' });
      const document = documentKey(sale.cliente_rif);
      const balance = await currentBalance(sql, sale, await useCompanyVatLedger(sql,context));
      if (balance.balance <= 0.01) return res.status(409).json({ error: 'La factura no tiene saldo pendiente y no requiere cobranza.' });
      const [assignment] = await sql`SELECT collector_uid FROM nexoss_client_collection_assignments WHERE client_document = ${document} LIMIT 1`;
      const collectorUid = assignment?.collector_uid || '';
      const dates = commercialDeliveryDates(req.body?.deliveryDate, new Date(), commercialCreditTermDays(context.companyId, sale.plazo_credito_dias));
      if (!dates) return res.status(400).json({error:'Indica una fecha real de entrega válida y no futura.'});
      const {dispatchedAt,dueAt,visitDueAt}=dates;
      const args = [randomUUID(), sale.id, sale.numero_factura, document, displayName(sale), sale.cliente_telefono || '', collectorUid, dispatchedAt.toISOString(), dueAt.toISOString(), visitDueAt.toISOString()];
      const insert = `INSERT INTO nexoss_dispatch_followups
        (id, sale_id, invoice_number, client_document, client_name, client_address, client_phone, collector_uid, dispatched_at, due_at, visit_due_at)
        SELECT $1,s.id,$3,$4,$5,COALESCE((SELECT client_address FROM nexoss_customer_addresses WHERE client_document=$4), (SELECT client_address FROM nexoss_client_collection_assignments WHERE client_document=$4), ''),$6,$7,$8,$9,$10
        FROM sales_transactions s WHERE s.id=$2 AND s.condicion_pago='credito' AND COALESCE(s.estado,'completada')<>'anulada' FOR UPDATE OF s
        ON CONFLICT (sale_id) DO NOTHING RETURNING sale_id`;
      const written = proof
        ? await sql.query(`WITH delivery AS (${insert})
          INSERT INTO nexoss_collection_delivery_proofs(company_id,sale_id,mime,content,sha256,received_by_uid)
          SELECT $11,sale_id,$12,decode($13,'base64'),$14,$15 FROM delivery RETURNING sale_id`,
          [...args, context.companyId, proof.mime, proof.data, proof.hash, context.uid])
        : await sql.query(insert,args);
      if (!written.length) return res.status(409).json({error:'La factura ya tiene un despacho registrado o dejó de estar activa. No se modificó.'});
      return res.status(201).json({ saved: true, dispatchedAt: dispatchedAt.toISOString(), dueAt: dueAt.toISOString(), visitDueAt: visitDueAt.toISOString(), proofSaved: Boolean(proof) });
    } catch { return res.status(503).json({ error: 'No se pudo registrar la entrega. Actualiza para comprobar su estado.' }); }
  });

  app.post('/api/collections/dispatch/:saleId/proof', adminOnly, async (req,res) => {
    const context=tenant(req); const sql=getNeonSql();
    if (!context?.connectionString || !sql || context.companyId!==FITGURT_DELIVERY_COMPANY_ID || req.get('X-Company-Id')!==context.companyId) return res.status(409).json({error:'La empresa activa cambió.'});
    const proof=readCollectionDeliveryProof(req.body?.deliveryProof);
    if (!proof) return res.status(400).json({error:'Adjunta una foto JPG o PNG, o un PDF válido de hasta 5 MB.'});
    try {
      await ensureCollectionsSchema(sql);
      await ensureCollectionDeliveryProofSchema(sql);
      const saleId=req.params.saleId;
      const [saved]=await sql`INSERT INTO nexoss_collection_delivery_proofs(company_id,sale_id,mime,content,sha256,received_by_uid)
        SELECT ${context.companyId},f.sale_id,${proof.mime},decode(${proof.data},'base64'),${proof.hash},${context.uid}
        FROM nexoss_dispatch_followups f JOIN sales_transactions s ON s.id=f.sale_id
        WHERE f.sale_id=${saleId} AND f.status<>'cancelled' AND COALESCE(s.estado,'completada')<>'anulada'
        ON CONFLICT(company_id,sale_id) DO NOTHING RETURNING sale_id`;
      if (saved) return res.status(201).json({saved:true});
      const [prior]=await sql`SELECT sha256 FROM nexoss_collection_delivery_proofs WHERE company_id=${context.companyId} AND sale_id=${saleId}`;
      if (prior?.sha256===proof.hash) return res.json({saved:true});
      return res.status(409).json({error:'La entrega no está registrada o ya tiene otro comprobante guardado.'});
    } catch { return res.status(503).json({error:'No se pudo guardar el recibido.'}); }
  });

  app.get('/api/collections/dispatch/:saleId/proof', adminOnly, async (req,res) => {
    const context=tenant(req); const sql=getNeonSql();
    res.set('Cache-Control','private, no-store');
    if (!context?.connectionString || !sql || context.companyId!==FITGURT_DELIVERY_COMPANY_ID || req.get('X-Company-Id')!==context.companyId) return res.status(409).end();
    try {
      await ensureCollectionsSchema(sql);
      await ensureCollectionDeliveryProofSchema(sql);
      const [row]=await sql`SELECT mime, encode(content,'base64') AS content FROM nexoss_collection_delivery_proofs
        WHERE company_id=${context.companyId} AND sale_id=${req.params.saleId}`;
      const extension=row?.mime==='application/pdf'?'pdf':row?.mime==='image/png'?'png':row?.mime==='image/jpeg'?'jpg':null;
      if (!extension) return res.status(404).end();
      res.set({'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",'Cross-Origin-Resource-Policy':'same-origin'});
      return res.type(row.mime).attachment(`recibido-entrega.${extension}`).send(Buffer.from(row.content,'base64'));
    } catch { return res.status(503).end(); }
  });

  app.get('/api/collections/tasks', async (req, res) => {
    const context = tenant(req); const sql = getNeonSql();
    if (!context || !sql) return res.status(503).json({ error: 'Base de datos no disponible.' });
    try {
      await ensureCollectionsSchema(sql); armReminderScheduler(context, sql);
      const rows = context.role === 'collector'
        ? await sql`SELECT * FROM nexoss_dispatch_followups WHERE collector_uid = ${context.platformUserId} AND ((status IN ('open','partial')) OR visit_completed_at IS NULL) ORDER BY due_at`
        : await sql`SELECT * FROM nexoss_dispatch_followups WHERE status IN ('open','partial') OR (status = 'paid' AND visit_completed_at IS NULL) ORDER BY due_at`;
      const withVat=await useCompanyVatLedger(sql,context);
      const proofSales = new Set<string>();
      if (context.connectionString && context.companyId===FITGURT_DELIVERY_COMPANY_ID && ['owner','admin'].includes(context.role) && rows.length) {
        await ensureCollectionDeliveryProofSchema(sql);
        const ids=rows.map((row: {sale_id:string})=>row.sale_id);
        for (const proof of await sql`SELECT sale_id FROM nexoss_collection_delivery_proofs WHERE company_id=${context.companyId} AND sale_id=ANY(${ids}::text[])`) proofSales.add(proof.sale_id);
      }
      const tasks = [];
      for (const row of rows as SaleRow[]) {
        const saleRows = await sql`SELECT id, total_usd, round(total_bs,2)::text AS total_bs, pagos FROM sales_transactions WHERE id = ${(row as any).sale_id} LIMIT 1`;
        if (!saleRows[0]) continue;
        const balance = await currentBalance(sql, { ...(row as any), ...(saleRows[0] as any) }, withVat);
        const paymentHistory = await sql`SELECT id, amount_usd, amount_bs, exchange_rate, method, reference, paid_at, recorded_by_uid FROM nexoss_collection_payments WHERE sale_id = ${(row as any).sale_id} ORDER BY paid_at ASC`;
        tasks.push({ ...row, ...balance, hasDeliveryProof:proofSales.has((row as any).sale_id), ...(vatIntakeEnabled(context)?{totalBs:saleRows[0].total_bs}:{}), payments: paymentHistory });
      }
      return res.json({ tasks });
    } catch (error) { console.error('[Cobranza] Error cargando tareas:', { companyId: context.companyId, uid: context.uid, role: context.role, message: error instanceof Error ? error.message : String(error) }); return res.status(503).json({ error: 'No se pudieron cargar las tareas de cobranza.' }); }
  });

  app.post('/api/collections/payments/:saleId', async (req, res) => {
    const context = tenant(req); const sql = getNeonSql();
    const saleId = String(req.params.saleId || '').trim();
    const amountBs = Number(req.body?.amountBs || 0);
    const rate = Number(req.body?.exchangeRate || 1);
    const amountUsd = Number(req.body?.amountUsd) || (amountBs > 0 && rate > 0 ? amountBs / rate : 0);
    const method = String(req.body?.method || '').trim().slice(0, 80);
    const reference = String(req.body?.reference || '').trim().slice(0, 100);
    if (!context || !sql || !saleId || !method || !(amountUsd > 0) || !Number.isFinite(amountUsd) || !Number.isFinite(amountBs) || amountBs < 0 || !(rate > 0) || !Number.isFinite(rate)) return res.status(400).json({ error: 'Datos del cobro inválidos.' });
    try {
      await ensureCollectionsSchema(sql);
      const cases = await sql`SELECT * FROM nexoss_dispatch_followups WHERE sale_id = ${saleId} AND status IN ('open','partial') LIMIT 1`;
      const followup = cases[0] as any;
      if (!followup) return res.status(404).json({ error: 'No existe una cobranza activa para esta factura.' });
      if (context.role === 'collector' && followup.collector_uid !== context.platformUserId) return res.status(403).json({ error: 'Esta cobranza no está asignada a tu usuario.' });
      if (await useCompanyVatLedger(sql,context)) {
        // Use the same invoice lock used by retentions, so a simultaneous payment cannot overpay.
        const [cash]=await sql`SELECT nexoss_add_collection_cash(${randomUUID()},${saleId},${Math.round(amountUsd*100)/100},
          ${amountBs},${rate},${method},${reference},${context.uid}) AS remaining`;
        const remaining=Number(cash.remaining);
        // A notification failure must not turn a committed payment into a retry.
        void sendWebPushToRoles(sql,['owner','admin'],{
          title:remaining===0?'Cobranza · Factura conciliada':'Cobranza · Abono registrado',
          body:`Factura ${followup.invoice_number} · Saldo restante: $${remaining.toFixed(2)}.`,
          url:'/?tab=collections',tag:`collection-payment-${saleId}-${Date.now()}`,
        }).catch(()=>undefined);
        return res.status(201).json({saved:true,remaining});
      }
      const sales = await sql`SELECT id, total_usd, pagos FROM sales_transactions WHERE id = ${saleId} LIMIT 1`;
      if (!sales[0]) return res.status(404).json({ error: 'Factura no encontrada.' });
      const balance = await currentBalance(sql, { ...(followup as any), ...(sales[0] as any) });
      if (amountUsd > balance.balance + 0.01) return res.status(400).json({ error: 'El cobro supera el saldo pendiente.' });
      await sql`INSERT INTO nexoss_collection_payments (id, sale_id, amount_usd, amount_bs, exchange_rate, method, reference, recorded_by_uid)
        VALUES (${randomUUID()}, ${saleId}, ${amountUsd}, ${amountBs}, ${rate}, ${method}, ${reference}, ${context.uid})`;
      const remaining = Math.max(0, Number((balance.balance - amountUsd).toFixed(2)));
      await sql`UPDATE nexoss_dispatch_followups SET status = ${remaining <= 0.01 ? 'paid' : 'partial'}, updated_at = NOW() WHERE sale_id = ${saleId}`;
      await sendWebPushToRoles(sql, ['owner', 'admin'], { title: remaining <= 0.01 ? 'Macizo · Factura cobrada' : 'Macizo · Abono registrado', body: `Factura ${followup.invoice_number} · Cliente ${followup.client_name} · Saldo restante: $${remaining.toFixed(2)}.`, url: '/?tab=collections', tag: `collection-payment-${saleId}-${Date.now()}` });
      return res.status(201).json({ saved: true, remaining });
    } catch (error) {
      if ((error as {code?:string})?.code==='P0001') return res.status(409).json({error:(error as Error).message});
      return res.status(503).json({ error: 'No se pudo registrar el cobro.' });
    }
  });

  app.get('/api/collections/visits', async (req, res) => {
    const context = tenant(req); const sql = getNeonSql();
    if (!context || !sql) return res.status(503).json({ error: 'Base de datos no disponible.' });
    try {
      await ensureCollectionsSchema(sql);
      const rows = context.role === 'collector'
        ? await sql`SELECT sale_id, invoice_number, client_document, client_name, client_address, client_phone, dispatched_at, visit_due_at, visit_completed_at, visit_completed_by_uid, visit_note
            FROM nexoss_dispatch_followups WHERE collector_uid = ${context.platformUserId} AND visit_due_at IS NOT NULL ORDER BY visit_due_at`
        : await sql`SELECT sale_id, invoice_number, client_document, client_name, client_address, client_phone, dispatched_at, visit_due_at, visit_completed_at, visit_completed_by_uid, visit_note
            FROM nexoss_dispatch_followups WHERE visit_due_at IS NOT NULL ORDER BY visit_due_at`;
      return res.json({ visits: rows });
    } catch (error) {
      console.error('[Visitas] Error cargando agenda:', error);
      return res.status(503).json({ error: 'No se pudo cargar la agenda de visitas.' });
    }
  });

  app.post('/api/collections/visits/:saleId', async (req, res) => {
    const context = tenant(req); const sql = getNeonSql(); const saleId = String(req.params.saleId || '').trim();
    const note = String(req.body?.note || '').trim().slice(0, 2000);
    if (!context || !sql || !saleId) return res.status(400).json({ error: 'Visita inválida.' });
    try {
      await ensureCollectionsSchema(sql);
      const updated = context.role === 'collector'
        ? await sql`UPDATE nexoss_dispatch_followups SET visit_completed_at = NOW(), visit_completed_by_uid = ${context.uid}, visit_note = ${note}, updated_at = NOW()
            WHERE sale_id = ${saleId} AND collector_uid = ${context.platformUserId} AND visit_completed_at IS NULL RETURNING id`
        : await sql`UPDATE nexoss_dispatch_followups SET visit_completed_at = NOW(), visit_completed_by_uid = ${context.uid}, visit_note = ${note}, updated_at = NOW()
            WHERE sale_id = ${saleId} AND visit_completed_at IS NULL RETURNING id`;
      return updated.length ? res.json({ saved: true }) : res.status(404).json({ error: 'La visita no existe, no está asignada a este cobrador o ya fue completada.' });
    } catch { return res.status(503).json({ error: 'No se pudo guardar la visita.' }); }
  });
}

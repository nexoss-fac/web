import type { Express, Request, Response } from 'express';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';
import { MAKD_CREDIT_SCHEMA } from '../collections/makdCreditSql.ts';

type Sql = { (query:TemplateStringsArray,...values:unknown[]):Promise<any[]>; query(statement:string):Promise<unknown> };
const ready = new WeakMap<Sql,Promise<void>>();
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const REQUEST_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function parseMakdPayment(body: any) {
  const requestId = typeof body?.requestId === 'string' ? body.requestId.toLowerCase() : '';
  const currency = body?.currency;
  const amount = typeof body?.amount === 'string' ? body.amount.trim().replace(',','.') : '';
  const rate = currency === 'USD' ? '1' : typeof body?.rate === 'string' ? body.rate.trim().replace(',','.') : '';
  const method = typeof body?.method === 'string' ? body.method.trim() : '';
  const reference = typeof body?.reference === 'string' ? body.reference.trim() : '';
  if (!REQUEST_ID.test(requestId) || !['USD','Bs'].includes(currency)
      || !/^\d{1,10}(?:\.\d{1,2})?$/.test(amount) || !/^\d{1,10}(?:\.\d{1,4})?$/.test(rate)
      || !(Number(amount)>0) || !(Number(rate)>0)
      || !['Efectivo','Transferencia','Pago móvil','Punto de venta','Zelle','Otro'].includes(method)
      || reference.length>100 || (method !== 'Efectivo' && !reference)) return null;
  return {requestId,currency,amount,rate,method,reference};
}
export function registerMakdCreditRoutes(app:Express, deps:{getNeonSql:()=>Sql|null; companyId:()=>string|undefined}) {
  type Handler = (req:Request,res:Response,sql:Sql,uid:string)=>Promise<unknown>;
  function withMakd(handler: Handler) {
    return async (req:Request,res:Response) => {
      res.set('Cache-Control','no-store');
      const tenant=tenantStorageContext.getStore(), companyId=deps.companyId()?.trim().toLowerCase();
      if (!companyId || tenant?.companyId.toLowerCase()!==companyId || tenant.industryTemplate!=='footwear'
          || !['owner','admin'].includes(tenant.role)) return res.status(403).json({error:'Crédito solo está disponible para la administración de MAKD Shop.'});
      const sql=deps.getNeonSql();
      if (!sql) return res.status(503).json({error:'No se pudo conectar al registro de crédito de MAKD Shop.'});
      try {
        if (!ready.has(sql)) ready.set(sql,(async()=>{for(const statement of MAKD_CREDIT_SCHEMA) await sql.query(statement);})()
          .catch(error=>{ready.delete(sql);throw error;}));
        await ready.get(sql);
        return await handler(req,res,sql,tenant.uid);
      } catch(error) {
        if ((error as {code?:string})?.code==='P0001') return res.status(409).json({error:(error as Error).message});
        if ((error as {code?:string})?.code==='23505') return res.status(409).json({error:'Esta solicitud ya fue registrada. Consulta el historial antes de reintentar.'});
        return res.status(503).json({error:'No se pudo completar la operación. Revisa el historial antes de repetir un abono.'});
      }
    };
  }
  app.get('/api/sales/credits',withMakd(async(req,res,sql)=>{
    const query=typeof req.query.q==='string' ? req.query.q.trim().slice(0,120) : '';
    const status=req.query.status==='paid' ? 'paid' : 'open';
    const pageRaw=typeof req.query.page==='string' ? req.query.page : '';
    const page=/^\d{1,5}$/.test(pageRaw) ? Number(pageRaw) : 0;
    const rows=await sql`WITH credits AS (
      SELECT id,numero_factura AS invoice,
             COALESCE(NULLIF(trim(concat_ws(' ',cliente_nombre,cliente_apellido)),''),'Cliente sin nombre') AS customer,
             fecha AS issued, total_usd AS total, nexoss_makd_credit_paid(id,pagos) AS paid
        FROM sales_transactions WHERE total_usd>0 AND nexoss_makd_is_customer_credit(condicion_pago,estado,pagos)
          AND position(lower(${query}) IN lower(concat_ws(' ',numero_factura,cliente_nombre,cliente_apellido)))>0
    ) SELECT *,greatest(0,total-paid) AS balance FROM credits
      WHERE CASE WHEN ${status}='paid' THEN total<=paid ELSE total>paid END
      ORDER BY issued DESC NULLS LAST,id DESC LIMIT 41 OFFSET ${page*40}`;
    res.json({rows:rows.slice(0,40),more:rows.length>40});
  }));
  app.get('/api/sales/credits/:saleId/payments',withMakd(async(req,res,sql)=>{
    const id=String(req.params.saleId??'');
    if (!ID.test(id)) return res.status(400).json({error:'Factura no válida.'});
    const [sale]=await sql`SELECT id FROM sales_transactions WHERE id=${id}
      AND nexoss_makd_is_customer_credit(condicion_pago,estado,pagos)`;
    if (!sale) return res.status(404).json({error:'Factura a crédito no encontrada.'});
    const rows=await sql`SELECT amount_usd,amount_bs,exchange_rate,method,reference,paid_at FROM nexoss_collection_payments
      WHERE sale_id=${id} ORDER BY paid_at DESC,id DESC`;
    res.json({rows});
  }));
  app.post('/api/sales/credits/:saleId/payments',withMakd(async(req,res,sql,uid)=>{
    const id=String(req.params.saleId??''), p=parseMakdPayment(req.body);
    if (!ID.test(id) || !p) return res.status(400).json({error:'Completa el monto, método y referencia. Si pagaron en Bs, indica la tasa aplicada.'});
    const [row]=await sql`SELECT nexoss_makd_add_credit_payment(${'makd-credit:'+p.requestId},${id},${p.currency},
      ${p.amount}::numeric,${p.rate}::numeric,${p.method},${p.reference},${uid}) AS result`;
    const result=row?.result;
    if (!result || !Number.isFinite(Number(result.remaining))) return res.status(503).json({error:'No se confirmó el abono. Consulta el historial.'});
    res.status(result.duplicate?200:201).json(result);
  }));
}

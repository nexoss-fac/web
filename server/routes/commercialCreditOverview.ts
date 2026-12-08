import type { Express } from 'express';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';

type Sql = { (query:TemplateStringsArray,...values:unknown[]):Promise<any[]>; query(query:string,params?:unknown[]):Promise<any[]> };
export function commercialOverviewSql(payments:boolean,retentions:boolean) {
  // The only interpolations are fixed SQL fragments selected from tenant-local schema metadata.
  const posted=payments?'COALESCE((SELECT SUM(a.amount_usd) FROM nexoss_collection_payments a WHERE a.sale_id=s.id),0)':'0::numeric';
  const retained=retentions?'COALESCE((SELECT SUM(r.amount_usd) FROM nexoss_vat_retentions_received r WHERE r.sale_id=s.id),0)':'0::numeric';
  return `WITH credits AS (
   SELECT id,numero_factura AS invoice,
          COALESCE(NULLIF(trim(concat_ws(' ',cliente_nombre,cliente_apellido)),''),'Cliente sin nombre') AS customer,
          fecha AS issued,total_usd AS total,
          round(COALESCE((SELECT sum(CASE
           WHEN COALESCE(p->>'monto_equivalente_usd',p->>'monto_usd','') ~ '^[0-9]{1,14}([.][0-9]{1,8})?$'
           THEN COALESCE(p->>'monto_equivalente_usd',p->>'monto_usd')::numeric ELSE 0 END)
           FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.pagos)='array' THEN s.pagos ELSE '[]'::jsonb END) p),0)+${posted},2) AS paid,
          ${retained} AS retained
   FROM sales_transactions s WHERE total_usd>0 AND condicion_pago='credito' AND COALESCE(estado,'completada')='completada'
    AND position(lower($1::text) IN lower(concat_ws(' ',numero_factura,cliente_nombre,cliente_apellido)))>0
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.pagos)='array' THEN s.pagos ELSE '[]'::jsonb END) p
       WHERE COALESCE(p->>'cuenta','') ILIKE '%cashea%' OR p->>'estado_liquidacion'='pendiente_banco')
  ) SELECT *,greatest(0,total-paid-retained) AS balance FROM credits
    WHERE CASE WHEN $2::text='paid' THEN total<=paid+retained ELSE total>paid+retained END
    ORDER BY issued DESC NULLS LAST,id DESC LIMIT 41 OFFSET $3::integer`;
}
export function registerCommercialCreditOverview(app:Express,getNeonSql:()=>Sql|null) {
  app.get('/api/sales/credits-overview',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const t=tenantStorageContext.getStore();
    if(!t?.companyId||!t.connectionString||t.industryTemplate==='health'||!['owner','admin'].includes(t.role))
      return res.status(403).json({error:'Tu rol o tipo de empresa no permite consultar créditos comerciales.'});
    const sql=getNeonSql();
    if(!sql)return res.status(503).json({error:'No se pudo consultar la empresa activa.'});
    const query=typeof req.query.q==='string'?req.query.q.trim().slice(0,120):'';
    const pageRaw=typeof req.query.page==='string'?req.query.page:'';
    const page=/^\d{1,5}$/.test(pageRaw)?Number(pageRaw):0;
    try{
      const [schema]=await sql`SELECT to_regclass('public.nexoss_collection_payments') IS NOT NULL AS payments,
        to_regclass('public.nexoss_vat_retentions_received') IS NOT NULL AS retentions`;
      const rows=await sql.query(commercialOverviewSql(schema?.payments===true,schema?.retentions===true),
        [query,req.query.status==='paid'?'paid':'open',page*40]);
      return res.json({rows:rows.slice(0,40),more:rows.length>40});
    }catch{
      return res.status(503).json({error:'No se pudieron leer los saldos de la empresa activa.'});
    }
  });
}

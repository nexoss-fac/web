import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { tenantStorageContext, type TenantAuthenticatedRequest, type TenantStorageContext } from '../multiempresa/companyAccess.ts';
import { DELIVERY_PROOF_MAX_BYTES, deliveryProofExtensions, deliveryProofFilename, isDeliveryProofIndustry, type DeliveryProof, type DeliveryProofMime } from '../../src/domain/orderDeliveryProof.ts';
import { encodeProofPdf, decodeStoredProof } from './orderDeliveryProofCompression.ts';
import { sniffDentalStudyFile } from './dentalStudyFiles.ts';

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
const idPattern = /^[A-Za-z0-9_-]{1,120}$/;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const route = '/api/customer-orders/:orderId/delivery-proofs';
const pageSize = 20;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const initialized = new WeakMap<Sql, Promise<void>>();

async function ensureProofSchema(sql: Sql) {
  let pending = initialized.get(sql);
  if (!pending) {
    pending = (async () => {
      await sql`CREATE TABLE IF NOT EXISTS nexoss_order_delivery_proofs (
        id uuid PRIMARY KEY,
        company_id text NOT NULL,
        order_id text NOT NULL REFERENCES nexoss_customer_orders(id) ON DELETE RESTRICT,
        invoice_sale_id text NOT NULL,
        invoice_number text NOT NULL,
        mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','application/pdf')),
        size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
        sha256 char(64) NOT NULL,
        encoding text NOT NULL DEFAULT 'identity' CHECK (encoding IN ('identity','gzip')),
        bytes bytea NOT NULL CHECK (
          (encoding='identity' AND octet_length(bytes)=size_bytes) OR
          (encoding='gzip' AND mime_type='application/pdf' AND octet_length(bytes)<size_bytes)
        ),
        uploaded_by text NOT NULL,
        uploaded_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (company_id,order_id,invoice_sale_id,sha256)
      )`;
      await sql`CREATE INDEX IF NOT EXISTS nexoss_order_delivery_proof_list_idx
        ON nexoss_order_delivery_proofs (company_id, order_id, uploaded_at DESC,id DESC)`;
    })().catch(error => { initialized.delete(sql); throw error; });
    initialized.set(sql,pending);
  }
  await pending;
}

type Row = { id: string; invoice_number: string; mime_type: DeliveryProofMime; size_bytes: number; stored_size_bytes: number; uploaded_at: string };
const metadata = (row: Row): DeliveryProof => ({
  id: row.id, invoiceNumber: row.invoice_number, mimeType: row.mime_type, sizeBytes: row.size_bytes, storedSizeBytes: row.stored_size_bytes, uploadedAt: row.uploaded_at,
});

export function registerOrderDeliveryProofRoutes(app: Express, deps: {
  getNeonSql: () => Sql | null;
  adminOnly: RequestHandler;
}) {
  type Handler = (req:Request,res:Response,sql:Sql,tenant:TenantStorageContext) => Promise<unknown>;
  function withManufacturing(handler:Handler) {
    return async(req:Request,res:Response) => {
      const bound = (req as TenantAuthenticatedRequest).tenant;
      const tenant = tenantStorageContext.getStore();
      res.set('Cache-Control','private, no-store');
      if(!bound?.uid || !tenant?.connectionString || bound.companyId!==tenant.companyId || bound.uid!==tenant.uid
          || bound.role!==tenant.role || bound.industryTemplate!==tenant.industryTemplate
          || !idPattern.test(bound.companyId) || !isDeliveryProofIndustry(bound.industryTemplate)
          || !['owner','admin'].includes(bound.role))
        return res.status(403).json({error:'Solo la administración de la empresa de manufactura puede acceder a estos comprobantes.'});
      if(typeof req.params.orderId!=='string' || !idPattern.test(req.params.orderId))
        return res.status(400).json({error:'Pedido inválido.'});
      const sql=deps.getNeonSql();
      if(!sql)return res.status(503).json({error:'Base de datos de la empresa no disponible.'});
      try{
        await ensureProofSchema(sql);
        return await handler(req,res,sql,bound);
      }catch{
        if(!res.headersSent)return res.status(503).json({error:'No se pudo acceder al comprobante. Intenta de nuevo.'});
      }
    };
  }
  // Check authorization before parsing the bounded body.
  const manufacturingOnly:RequestHandler=(req,res,next)=>{
    const t=(req as TenantAuthenticatedRequest).tenant;
    res.set('Cache-Control','private, no-store');
    if(!t?.connectionString || !isDeliveryProofIndustry(t.industryTemplate) || !['owner','admin'].includes(t.role)){
      res.status(403).json({error:'El comprobante solo está disponible para administradores de manufactura.'});return;
    }
    next();
  };
  const raw=express.raw({type:'application/octet-stream',limit:DELIVERY_PROOF_MAX_BYTES,inflate:false});
  const receiveFile:RequestHandler=(req,res,next)=>{
    if(!req.is('application/octet-stream')){res.status(415).json({error:'Carga un comprobante desde el pedido.'});return;}
    raw(req,res,(err?:{status?:number})=>{
      if(!err){next();return;}
      if(err.status===413){res.status(413).json({error:'El comprobante supera 5 MB.'});return;}
      res.status(400).json({error:'No se pudo leer el comprobante.'});
    });
  };
  app.get(route,deps.adminOnly,withManufacturing(async(req,res,sql,tenant)=>{
    const offset=req.query.offset===undefined?0:typeof req.query.offset==='string' && /^\d{1,5}$/.test(req.query.offset)?Number(req.query.offset):-1;
    if(offset<0 || offset>10000)return res.status(400).json({error:'Página inválida.'});
    const rows=await sql`SELECT p.id,p.invoice_number,p.mime_type,p.size_bytes,p.stored_size_bytes,p.uploaded_at
      FROM nexoss_customer_orders o
      LEFT JOIN LATERAL (
        SELECT id,invoice_number,mime_type,size_bytes,octet_length(bytes) AS stored_size_bytes,uploaded_at FROM nexoss_order_delivery_proofs
        WHERE company_id=${tenant.companyId} AND order_id=o.id
        ORDER BY uploaded_at DESC,id DESC LIMIT ${pageSize+1} OFFSET ${offset}
      ) p ON TRUE WHERE o.id=${req.params.orderId} ORDER BY p.uploaded_at DESC,p.id DESC`;
    if(!rows.length)return res.status(404).json({error:'Pedido no encontrado.'});
    const proofs=(rows as Row[]).filter(row=>row.id);
    return res.json({proofs:proofs.slice(0,pageSize).map(metadata),nextOffset:proofs.length>pageSize && offset+pageSize<=10000?offset+pageSize:null});
  }));
  app.post(route,deps.adminOnly,manufacturingOnly,receiveFile,withManufacturing(async(req,res,sql,tenant)=>{
    const orderId=req.params.orderId;
    const invoiceId=req.get('x-nexoss-delivery-invoice');
    if(!invoiceId || !idPattern.test(invoiceId))return res.status(400).json({error:'Vincula la factura al despacho antes de guardar el comprobante.'});
    const bytes:unknown=req.body;
    // The existing structural checker bounds image dimensions and validates JPEG/PNG/PDF bytes.
    const mime=sniffDentalStudyFile(bytes,DELIVERY_PROOF_MAX_BYTES);
    if(!Buffer.isBuffer(bytes) || !mime)return res.status(415).json({error:'Elige una foto JPG o PNG, o un PDF válido de hasta 5 MB.'});
    const [order]=await sql`SELECT id FROM nexoss_customer_orders WHERE id=${orderId}`;
    if(!order)return res.status(404).json({error:'Pedido no encontrado.'});
    const hash=sha(bytes);
    const stored=mime==='application/pdf' ? await encodeProofPdf(bytes,hash) : {bytes,encoding:'identity'};
    // Compare the expected invoice with the committed order, to avoid attaching a
    // file to a different invoice after concurrent dispatch or a company switch.
    const [inserted]=await sql`WITH linked_order AS MATERIALIZED (
      SELECT id,invoice_sale_id FROM nexoss_customer_orders
      WHERE id=${orderId} AND invoice_sale_id=${invoiceId} AND status IN ('partial','dispatched')
      FOR UPDATE
    )
      INSERT INTO nexoss_order_delivery_proofs
        (id,company_id,order_id,invoice_sale_id,invoice_number,mime_type,size_bytes,sha256,encoding,bytes,uploaded_by)
      SELECT ${randomUUID()}::uuid,${tenant.companyId},o.id,i.id,i.numero_factura,${mime},${bytes.length},${hash},${stored.encoding},
        decode(${stored.bytes.toString('base64')},'base64'),${tenant.platformUserId||tenant.uid}
      FROM linked_order o JOIN sales_transactions i ON i.id=o.invoice_sale_id
      WHERE COALESCE(i.estado,'completada')<>'anulada'
      ON CONFLICT(company_id,order_id,invoice_sale_id,sha256) DO NOTHING
      RETURNING id,invoice_number,mime_type,size_bytes,octet_length(bytes) AS stored_size_bytes,uploaded_at`;
    if(inserted)return res.status(201).json({proof:metadata(inserted)});
    const [prior]=await sql`SELECT id,invoice_number,mime_type,size_bytes,octet_length(bytes) AS stored_size_bytes,uploaded_at FROM nexoss_order_delivery_proofs
      WHERE company_id=${tenant.companyId} AND order_id=${orderId} AND invoice_sale_id=${invoiceId} AND sha256=${hash}`;
    if(prior)return res.json({proof:metadata(prior),duplicate:true});
    return res.status(409).json({error:'El pedido todavía no registra ese despacho o cambió de factura. Actualiza el pedido y revisa el vínculo.'});
  }));
  app.get(route+'/:proofId/file',deps.adminOnly,withManufacturing(async(req,res,sql,tenant)=>{
    const proofId=req.params.proofId;
    if(typeof proofId!=='string'||!uuidPattern.test(proofId))return res.status(404).json({error:'Comprobante no encontrado.'});
    const [row]=await sql`SELECT id,mime_type,size_bytes,sha256,encoding,
      CASE WHEN ${req.method==='HEAD'} THEN NULL ELSE encode(bytes,'base64') END AS base64
      FROM nexoss_order_delivery_proofs
      WHERE company_id=${tenant.companyId} AND order_id=${req.params.orderId} AND id=${proofId}::uuid LIMIT 1`;
    if(!row)return res.status(404).json({error:'Comprobante no encontrado.'});
    if(!Object.hasOwn(deliveryProofExtensions,row.mime_type))return res.status(503).json({error:'Formato guardado no disponible.'});
    const head=req.method==='HEAD';
    const bytes=head?null:await decodeStoredProof(Buffer.from(row.base64||'','base64'),row.encoding,row.size_bytes,row.sha256);
    if(!head && !bytes)return res.status(503).json({error:'No se pudo verificar el archivo.'});
    res.set({'Content-Type':row.mime_type,'Content-Length':String(row.size_bytes),
      'Content-Disposition':`attachment; filename="${deliveryProofFilename({id:row.id,mimeType:row.mime_type})}"`,
      'Content-Security-Policy':"default-src 'none'; sandbox",'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'});
    return res.end(bytes||undefined);
  }));
}

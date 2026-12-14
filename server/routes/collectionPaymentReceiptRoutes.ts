import type {Express,RequestHandler} from 'express';
import {createHash,randomUUID} from 'node:crypto';
import {tenantStorageContext,type TenantAuthenticatedRequest} from '../multiempresa/companyAccess.ts';
import {vatIntakeEnabled} from '../collections/vatCompanyPolicy.ts';
import {COLLECTION_PAYMENT_RECEIPT_SCHEMA,CONCILIATE_COLLECTION_PAYMENT} from '../collections/paymentReceiptSql.ts';

import {FITGURT_DELIVERY_COMPANY_ID} from '../../src/domain/commercialDeliveryDate.ts';
import {COLLECTION_RECEIPT_CORRECTION_SCHEMA,CORRECT_COLLECTION_RECEIPT} from '../collections/paymentReceiptCorrectionSql.ts';

const canCorrect=(ctx:ReturnType<typeof tenant>)=>ctx?.companyId===FITGURT_DELIVERY_COMPANY_ID &&
  ctx.role==='owner' && vatIntakeEnabled(ctx) && process.env.NEXOSS_FITGURT_RECEIPT_CORRECTION==='true';
const root='/api/collections/payment-receipts';
const maxBytes=5*1024*1024;
type Sql=any;
const tenant=(req:TenantAuthenticatedRequest)=>req.tenant||tenantStorageContext.getStore();
const media=(bytes:Buffer)=>{
  if(bytes.subarray(0,5).toString('ascii')==='%PDF-') return 'application/pdf';
  if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255) return 'image/jpeg';
  return '';
};

export function registerCollectionPaymentReceiptRoutes(app:Express,deps:{
  adminOnly:RequestHandler;getNeonSql:()=>Sql;ensureLedger:(sql:Sql)=>Promise<void>;
}){
  const initPromises=new WeakMap<object,Promise<void>>();
  const init=async(sql:Sql)=>{
    if(!initPromises.has(sql)){
      const promise=(async()=>{
        await deps.ensureLedger(sql);
        await sql.query(COLLECTION_PAYMENT_RECEIPT_SCHEMA);
        await sql.query(CONCILIATE_COLLECTION_PAYMENT);
      })().catch(e=>{initPromises.delete(sql);throw e;});
      initPromises.set(sql,promise);
    }
    await initPromises.get(sql);
  };
  const correctionInitPromises=new WeakMap<object,Promise<void>>();
  const initCorrection=async(sql:Sql)=>{
    if(!correctionInitPromises.has(sql)){
      const promise=(async()=>{
        await init(sql);
        await sql.query(COLLECTION_RECEIPT_CORRECTION_SCHEMA);
        await sql.query(CORRECT_COLLECTION_RECEIPT);
      })().catch(e=>{correctionInitPromises.delete(sql);throw e;});
      correctionInitPromises.set(sql,promise);
    }
    await correctionInitPromises.get(sql);
  };
  app.get(root,deps.adminOnly,async(req,res)=>{
    const ctx=tenant(req),sql=deps.getNeonSql(),saleId=String(req.query.saleId||'').trim();
    if(!vatIntakeEnabled(ctx)||!sql) return res.status(404).json({error:'Comprobantes de cobro no disponibles.'});
    if(!saleId||saleId.length>100) return res.status(400).json({error:'Selecciona una factura.'});
    try{
      const [schema]=await sql`SELECT to_regclass('public.nexoss_collection_payment_receipts') IS NOT NULL AS installed`;
      if(schema?.installed!==true) return res.json({data:[],canCorrect:canCorrect(ctx)});
      const data=await sql`SELECT p.id,p.reference,p.amount_bs::text AS "amountBs",p.amount_usd::text AS "amountUsd",p.exchange_rate::text AS rate,
        r.payment_day::text AS day,r.rate_source AS "rateSource"
        FROM nexoss_collection_payment_receipts r JOIN nexoss_collection_payments p ON p.id=r.payment_id
        WHERE p.sale_id=${saleId} ORDER BY r.payment_day DESC,r.created_at DESC LIMIT 50`;
      return res.set('Cache-Control','private, no-store').json({data,canCorrect:canCorrect(ctx)});
    }catch{return res.status(503).json({error:'No se pudieron consultar los comprobantes de pago.'});}
  });
  app.get(root+'/archive',deps.adminOnly,async(req,res)=>{
    const ctx=tenant(req),sql=deps.getNeonSql(),invoice=String(req.query.invoice||'').trim().toUpperCase();
    if(!vatIntakeEnabled(ctx)||!sql) return res.status(404).json({error:'Comprobantes de cobro no disponibles.'});
    if(!/^[A-Z0-9][A-Z0-9./-]{0,58}$/.test(invoice)) return res.status(400).json({error:'Indica el número de la factura.'});
    try{
      const [schema]=await sql`SELECT to_regclass('public.nexoss_collection_payment_receipts') IS NOT NULL AS installed`;
      if(schema?.installed!==true) return res.json({data:[]});
      const data=await sql`SELECT p.id,p.reference,p.amount_bs::text AS "amountBs",p.amount_usd::text AS "amountUsd",p.exchange_rate::text AS rate,
        r.payment_day::text AS day,r.rate_source AS "rateSource",s.numero_factura AS invoice
        FROM nexoss_collection_payment_receipts r JOIN nexoss_collection_payments p ON p.id=r.payment_id
        JOIN sales_transactions s ON s.id=p.sale_id
        WHERE upper(trim(s.numero_factura))=${invoice}
        ORDER BY r.payment_day DESC,r.created_at DESC LIMIT 50`;
      return res.json({data});
    }catch{return res.status(503).json({error:'No se pudieron consultar los comprobantes de pago.'});}
  });
  app.post(root,deps.adminOnly,async(req,res)=>{
    const ctx=tenant(req),sql=deps.getNeonSql();
    if(!ctx||!vatIntakeEnabled(ctx)||!sql) return res.status(404).json({error:'Comprobantes de cobro no disponibles.'});
    const saleId=String(req.body?.saleId||'').trim(),day=String(req.body?.day||'').trim();
    const bs=String(req.body?.amountBs||'').trim(),rate=String(req.body?.rate||'').trim();
    const method=String(req.body?.method||'').trim();
    const reference=String(req.body?.reference||'').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
    const rateSource=req.body?.rateSource;
    const b64=typeof req.body?.file==='string'?req.body.file:'';
    const date=new Date(day+'T00:00:00Z');
    if(!saleId||saleId.length>100||!/^(20\d\d)-\d\d-\d\d$/.test(day)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==day||
      !/^\d{1,12}(?:\.\d{1,2})?$/.test(bs)||Number(bs)<=0||!/^\d{1,10}(?:\.\d{1,4})?$/.test(rate)||Number(rate)<=0||
      !['Transferencia','Pago Móvil','Punto de Venta','Efectivo Bs'].includes(method)||reference.length<3||reference.length>80||
      !['manual','recorded'].includes(rateSource)||req.body?.reviewed!==true||!b64||b64.length>6990508||b64.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)){
      return res.status(400).json({error:'Revisa fecha, referencia, monto en Bs, tasa y comprobante antes de confirmar.'});
    }
    const original=Buffer.from(b64,'base64'),mime=media(original);
    if(!mime||original.length>maxBytes) return res.status(400).json({error:'Adjunta un PDF, JPG o PNG válido de hasta 5 MB.'});
    const rawName=typeof req.body?.fileName==='string'?req.body.fileName:'';
    const filename=rawName.split(/[\\/]/).pop()?.replace(/[^\p{L}\p{N}_. -]/gu,'').slice(0,160)||'comprobante';
    try{
      await init(sql);
      const hash=createHash('sha256').update(original).digest('hex');
      const [row]=await sql`SELECT nexoss_conciliate_collection_payment(${randomUUID()},${saleId},${bs}::numeric,${rate}::numeric,${day}::date,
        ${method},${reference},${ctx.uid},${filename},${mime},${b64},${hash},${rateSource}) AS result`;
      return res.status(row.result?.duplicate?200:201).json(row.result);
    }catch(e){
      const code=(e as {code?:string})?.code;
      if(code==='P0001') return res.status(409).json({error:(e as Error).message});
      if(code==='23505') return res.status(409).json({error:'El comprobante ya fue registrado. Revisa el historial antes de reintentar.'});
      return res.status(503).json({error:'No se confirmó el abono. Revisa el historial antes de reintentar.'});
    }
  });
  app.post(root+'/:paymentId/correct-amount',deps.adminOnly,async(req,res)=>{
    const ctx=tenant(req),sql=deps.getNeonSql();
    if(!ctx||!canCorrect(ctx)||!sql) return res.status(404).json({error:'Rectificación no disponible.'});
    const paymentId=String(req.params.paymentId||''),saleId=String(req.body?.saleId||'').trim();
    const oldBs=String(req.body?.oldBs||''),newBs=String(req.body?.newBs||'');
    const requestId=String(req.body?.requestId||''),reason=String(req.body?.reason||'').trim();
    const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
    const bsPattern=/^\d{1,12}(?:\.\d{1,2})?$/;
    if(!idPattern.test(paymentId)||!idPattern.test(requestId)||!saleId||saleId.length>100||
      !bsPattern.test(oldBs)||!bsPattern.test(newBs)||Number(oldBs)<=0||Number(newBs)<=0||
      reason.length<12||reason.length>450||req.body?.reviewed!==true){
      return res.status(400).json({error:'Verifica el comprobante original y explica el motivo de la rectificación.'});
    }
    try{
      // Not installed or callable via the app until the owner-only pilot is enabled.
      await initCorrection(sql);
      const [row]=await sql`SELECT nexoss_correct_collection_receipt(${requestId}::uuid,${saleId},${paymentId},
        ${oldBs}::numeric,${newBs}::numeric,${reason},${ctx.uid}) AS result`;
      return res.json(row.result);
    }catch(e){
      if((e as {code?:string})?.code==='P0001') return res.status(409).json({error:(e as Error).message});
      return res.status(503).json({error:'No se confirmó la rectificación. Revisa el historial antes de reintentar.'});
    }
  });
  app.get(root+'/:paymentId/file',deps.adminOnly,async(req,res)=>{
    const ctx=tenant(req),sql=deps.getNeonSql(),id=String(req.params.paymentId||'');
    if(!vatIntakeEnabled(ctx)||!sql||!/^[a-f0-9-]{36}$/i.test(id)) return res.status(404).end();
    try{
      const [schema]=await sql`SELECT to_regclass('public.nexoss_collection_payment_receipts') IS NOT NULL AS installed`;
      if(schema?.installed!==true) return res.status(404).end();
      const [row]=await sql`SELECT media_type,encode(original,'base64') AS content FROM nexoss_collection_payment_receipts WHERE payment_id=${id}`;
      if(!row?.content) return res.status(404).end();
      const ext=row.media_type==='application/pdf'?'pdf':row.media_type==='image/png'?'png':'jpg';
      return res.set('Cache-Control','private, no-store').set('X-Content-Type-Options','nosniff')
        .attachment('comprobante-de-pago.'+ext).type(row.media_type).send(Buffer.from(row.content,'base64'));
    }catch{return res.status(503).end();}
  });
}

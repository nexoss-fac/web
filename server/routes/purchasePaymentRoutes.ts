import type { Express, Request, RequestHandler, Response } from 'express';
import { listPurchasePayments, recordPurchasePayment, summarizePurchasePayments, PurchasePaymentError } from '../purchases/purchasePayments.ts';
import { purchasePaymentsEnabledForCompany } from '../purchases/purchasePaymentPolicy.ts';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';

export function registerPurchasePaymentRoutes(app:Express, adminOnly:RequestHandler, deps: {list:typeof listPurchasePayments;record:typeof recordPurchasePayment;enabled:()=>boolean;summary?:typeof summarizePurchasePayments}={
  list:listPurchasePayments,
  record:recordPurchasePayment,
  enabled:()=>purchasePaymentsEnabledForCompany(tenantStorageContext.getStore()?.companyId),
}) {
  const handleError=(res:Response,error:unknown) => error instanceof PurchasePaymentError
    ? res.status(error.status).json({success:false,error:error.message})
    : res.status(503).json({success:false,error:'No se pudo comprobar el pago. Revisa la factura y su saldo antes de reintentar.'});
  const tenantFor=(res:Response) => {
    res.setHeader('Cache-Control','private, no-store');
    const tenant=tenantStorageContext.getStore();
    // Pilot is explicitly the footwear purchase flow; no new access for clinics,
    // food manufacturing or delegated users until their workflows are reviewed.
    if (!tenant?.uid || !tenant.companyId || !['owner','admin'].includes(tenant.role) || tenant.industryTemplate!=='footwear') {
      res.status(403).json({success:false,error:'No tienes autorización para registrar pagos de compras de calzado.'});
      return null;
    }
    return tenant;
  };
  app.get('/api/purchases/payments/status',adminOnly,(_req:Request,res:Response)=>{
    const tenant=tenantFor(res); if(!tenant)return;
    return res.json({success:true,enabled:deps.enabled()});
  });
  app.get('/api/purchases/payments/summary',adminOnly,async(req:Request,res:Response)=>{
    const tenant=tenantFor(res); if(!tenant)return;
    try {
      const month=typeof req.query.month==='string'?req.query.month:'';
      const totals=await (deps.summary??summarizePurchasePayments)(tenant.companyId,month);
      return res.json({success:true,enabled:deps.enabled(),...totals});
    } catch(error){return handleError(res,error);}
  });
  app.get('/api/purchases/payments',adminOnly,async(req:Request,res:Response)=>{
    const tenant=tenantFor(res); if(!tenant)return;
    if(!deps.enabled())return res.status(403).json({success:false,error:'Los pagos de compras aún no están habilitados.'});
    try {
      const search=typeof req.query.q==='string'?req.query.q.trim().slice(0,120):'';
      return res.json({success:true,...await deps.list(tenant.companyId,search)});
    } catch(error){return handleError(res,error);}
  });
  app.post('/api/purchases/payments',adminOnly,async(req:Request,res:Response)=>{
    const tenant=tenantFor(res); if(!tenant)return;
    if(!deps.enabled())return res.status(403).json({success:false,error:'Los pagos de compras aún no están habilitados.'});
    try {
      const result=await deps.record(tenant,req.body);
      return res.status(result.alreadySaved?200:201).json({success:true,...result});
    } catch(error){return handleError(res,error);}
  });
}

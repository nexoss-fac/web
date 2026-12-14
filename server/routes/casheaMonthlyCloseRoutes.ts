import type { Express, Request, RequestHandler } from 'express';
import pg from 'pg';
import { tenantStorageContext, type TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { hasMakdCreditWorkspace } from '../../src/domain/makdCreditCompany.ts';
import type { CasheaQuery } from '../banking/casheaQuotaLink.ts';
import { closeEvidence, closePeriod, CloseConflict, getSavedClose, recordClose } from '../banking/casheaMonthlyCloseStore.ts';

type Run = <T>(connection: string, write: boolean, action:(q:CasheaQuery)=>Promise<T>)=>Promise<T>;
const run:Run= async (connection,write,action)=>{
  const pgClient=new pg.Client({connectionString:connection,connectionTimeoutMillis:4000});
  await pgClient.connect();
  try{
    await pgClient.query(write?'BEGIN':'BEGIN READ ONLY');
    await pgClient.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='2s'; SET LOCAL idle_in_transaction_session_timeout='8s'");
    if(write) {
      // Serializes ledger/bank edits while checking uniqueness. No existing rows are mutated.
      await pgClient.query('LOCK TABLE bank_reconciliations IN SHARE ROW EXCLUSIVE MODE; LOCK TABLE accounting_entries IN SHARE MODE');
    }
    const value=await action((query,params)=>pgClient.query(query,params));
    await pgClient.query('COMMIT');return value;
  }catch(err){await pgClient.query('ROLLBACK').catch(()=>{});throw err;}
  finally{await pgClient.end();}
};
function connection(req:Request) {
  const t=(req as TenantAuthenticatedRequest).tenant;
  const ctx=tenantStorageContext.getStore();
  if(!t?.uid||!ctx?.connectionString||ctx.companyId!==t.companyId||!hasMakdCreditWorkspace(t.companyId,t.industryTemplate))return null;
  return {uid:t.uid,db:ctx.connectionString};
}
export function registerCasheaMonthlyCloseRoutes(app:Express, adminOnly:RequestHandler, init:()=>Promise<void>, execute=run){
  const path='/api/bank-reconciliations/cashea-monthly-close/:period';
  app.get(path,adminOnly,async(req,res)=>{
    res.set('Cache-Control','no-store');
    const c=connection(req);const period=req.params.period;
    if(!c)return res.sendStatus(403);
    if(!closePeriod(period))return res.sendStatus(400);
    try{await init();return res.json({close:await execute(c.db,false,q=>getSavedClose(q,period))});}
    catch{return res.status(503).json({error:'No se pudo consultar el cierre.'});}
  });
  app.post(path,adminOnly,async(req,res)=>{
    res.set('Cache-Control','no-store');
    const c=connection(req);
    if(!c)return res.sendStatus(403);
    const v=closeEvidence(req.body);
    if(!v||v.period!==req.params.period)return res.status(400).json({error:'Revisa período, neto, depósito, factura, asiento y ambos PDF antes de guardar.'});
    const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    if(v.summary.issueDate>today||v.summary.depositDate>today||v.period>=today.slice(0,7))return res.status(400).json({error:'El mes debe haber terminado y las fechas no pueden ser futuras.'});
    try{
      await init();
      return res.json({close:await execute(c.db,true,q=>recordClose(q,v,c.uid))});
    }catch(e){
      if(e instanceof CloseConflict)return res.status(409).json({error:e.message});
      return res.status(503).json({error:'No se confirmó el guardado. Consulta el mes antes de volver a intentar.'});
    }
  });
  app.get([path+'/pdf',path+'/receipt'],adminOnly,async(req,res)=>{
    res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
    const c=connection(req);const period=req.params.period;
    if(!c)return res.sendStatus(403);
    if(!closePeriod(period))return res.sendStatus(400);
    try{
      await init();
      const isReceipt=req.path.endsWith('/receipt');
      const query=isReceipt?'SELECT receipt AS pdf FROM cashea_monthly_closes WHERE period=$1':'SELECT pdf FROM cashea_monthly_closes WHERE period=$1';
      const row=await execute(c.db,false,async q=>(await q(query,[period])).rows[0]);
      if(!row||!Buffer.isBuffer(row.pdf))return res.sendStatus(404);
      return res.attachment((isReceipt?'comprobante-pago-cashea-':'factura-comision-cashea-')+period+'.pdf').type('application/octet-stream').send(row.pdf);
    }catch{return res.sendStatus(503);}
  });
}

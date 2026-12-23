/** Production-shaped read-only contract, DELIBERATELY NOT registered in server.ts.
 * No payment can be credited by this route. Before mounting it, the owner must
 * approve receiving-account exclusivity, cutover, valuation and actual API access.
 * Checkout and alternative payment writes remain out of scope at this stage.
 */
import type { Express } from 'express';
import { createHash } from 'node:crypto';
import { tenantStorageContext,type TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { guardBinancePayPolicy,permittedBinancePayScope,type BinancePayCompanyPolicy,type BinancePayEnvironment } from '../banking/binancePayPolicy.ts';
import { verifyBinancePayReceipt } from '../banking/binancePay.ts';
import { parseBinancePayPreviewInput,type BinancePayPreviewResult } from '../../src/domain/binancePayPreview.ts';

export interface BinancePayPreviewRouteDeps {
  /** Fetch persisted, authenticated setting for exactly the given company; no browser input. */
  readCompanyPolicy: (companyId:string)=>Promise<BinancePayCompanyPolicy|null>;
  /** Read both claims AND historical exclusion registry. Unknown/missing schema/database must not be 'available'. */
  readReferenceAvailability: (companyId:string,reference:string)=>Promise<'available'|'claimed'|'excluded'|'unknown'>;
  /** Distributed per receiving UID read quota. Must fail closed if limiter unavailable. */
  acquireReadSlot: (companyId:string,receiverHash:string)=>Promise<boolean>;
  env?:BinancePayEnvironment;
  now?:()=>number;
  fetchImpl?:typeof fetch; // injected ONLY by isolated tests; default is real signed GET.
}
const error=(code:string,message:string):BinancePayPreviewResult=>({ok:false,applyAllowed:false,code,message});
const decimal=(cents:string)=>{const n=BigInt(cents);return (n/100n)+'.'+(n%100n).toString().padStart(2,'0');};

export function registerBinancePayPreviewRoutes(app:Express,deps:BinancePayPreviewRouteDeps){
  app.post('/api/pos/binance-pay/preview',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const scope=tenantStorageContext.getStore();
    const requestScope=(req as TenantAuthenticatedRequest).tenant;
    // The global tenant middleware authenticates membership, module, role. This
    // route also checks the matching context, including platform member identity;
    // no client-provided company ID or caller-supplied proof is accepted.
    if(!scope||!requestScope||!scope.platformUserId||
      requestScope.platformUserId!==scope.platformUserId||requestScope.uid!==scope.uid||
      requestScope.companyId!==scope.companyId||requestScope.role!==scope.role||
      requestScope.industryTemplate!==scope.industryTemplate||!permittedBinancePayScope(scope))
      return res.status(403).json(error('FORBIDDEN','No tienes acceso a la consulta de Binance Pay.'));
    const env=deps.env??process.env;
    if(env.NEXOSS_BINANCE_PAY_PILOT_ENABLED!=='true')return res.status(503).json(error('DISABLED','Binance Pay aún no está habilitado.'));
    const input=parseBinancePayPreviewInput(req.body);
    if(!input)return res.status(400).json(error('INVALID_INPUT','Solo se admite el ID exacto de la transacción y el importe USDT.'));
    try{
      const now=(deps.now??Date.now)();
      const policy=await deps.readCompanyPolicy(scope.companyId);
      const guard=guardBinancePayPolicy(scope,policy,env,now);
      if(guard.ok===false)return res.status(503).json(error(guard.code,'Binance Pay no está disponible para esta empresa.'));
      const availability=await deps.readReferenceAvailability(scope.companyId,input.transactionId);
      if(availability==='claimed'||availability==='excluded')
        return res.status(409).json(error('UNAVAILABLE_REFERENCE','La referencia ya está vinculada o excluida del nuevo flujo.'));
      if(availability!=='available')return res.status(503).json(error('UNAVAILABLE_LEDGER','No se pudo consultar el registro de referencias.'));
      const receiverHash=createHash('sha256').update(guard.config.receiver).digest('hex');
      if(await deps.acquireReadSlot(scope.companyId,receiverHash)!==true)
        return res.status(429).json(error('RATE_LIMIT','Consulta temporalmente limitada. Intenta más tarde.'));
      const result=await verifyBinancePayReceipt(scope,input,{env,companyPolicy:policy,now:()=>now,fetchImpl:deps.fetchImpl});
      if(result.ok===false)return res.status(result.code==='PROVIDER_UNAVAILABLE'?503:422)
        .json(error(result.code,'No se pudo confirmar la observación por Binance Pay.'));
      // Reject a stale observation if the company switches its policy or closes
      // access while awaiting Binance. No claim has been made.
      const updatedPolicy=await deps.readCompanyPolicy(scope.companyId);
      const current=guardBinancePayPolicy(scope,updatedPolicy,env,(deps.now??Date.now)());
      if(current.ok===false||current.config.cutoff!==guard.config.cutoff||
         current.config.receiver!==guard.config.receiver||current.config.apiKey!==guard.config.apiKey||current.config.policyId!==guard.config.policyId||
         current.config.rateAtoms!==guard.config.rateAtoms||current.config.validFrom!==guard.config.validFrom||
         current.config.validUntil!==guard.config.validUntil)
        return res.status(409).json(error('POLICY_CHANGED','La política cambió. Repite la consulta.'));
      if(await deps.readReferenceAvailability(scope.companyId,input.transactionId)!=='available')
        return res.status(409).json(error('UNAVAILABLE_REFERENCE','Vuelve a consultar la referencia; su estado cambió.'));
      const r=result.receipt;
      const body:BinancePayPreviewResult={
        ok:true,status:'OBSERVED_ONLY',applyAllowed:false,transactionId:r.transactionId,amountUsdt:r.amountUsdt,
        usdEquivalent:decimal(r.usdEquivalentCents),usdPerUsdt:r.usdPerUsdt,valuationPolicyId:r.valuationPolicyId,
        transactionTime:new Date(r.transactionTime).toISOString(),
      };
      // Never return the internal receipt, receiver hash, account info, secrets,
      // or an opaque token which the client could reuse to create a payment.
      return res.json(body);
    } catch {
      return res.status(503).json(error('UNAVAILABLE','No se pudo completar la consulta. No se registró ningún pago.'));
    }
  });
}

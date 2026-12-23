/** Synthetic in-process backend ONLY. Not imported by any application entrypoint,
 * does not listen on a port, does not read any real credentials or contact Binance.
 */
import { createHash, randomUUID } from 'node:crypto';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import { syntheticPolicy } from '../../server/banking/binancePayTestFixtures.ts';
import { verifyBinancePayReceipt, type VerifiedBinancePayReceipt } from '../../server/banking/binancePay.ts';
import { BINANCE_PAY_CLAIMS_SCHEMA, BINANCE_PAY_CLAIM_INSERT, binancePayClaimParameters } from '../../server/banking/binancePayClaim.ts';
import { INVOICE_CHECKOUT_FUNCTION, INVOICE_CHECKOUT_UUID } from '../../server/sales/invoiceCheckout.ts';
import { MN_RECTIFICATION_SCHEMA } from '../../server/sales/invoiceRectification.ts';
import { validateSaleTotals } from '../../server/sales/saleTotals.ts';
import { buildSaleTransfer, validateSaleTransfers, type TransferDetails } from '../../src/domain/saleBankTransfer.ts';
import type { SalePayment } from '../../src/types.ts';

export interface PreviewScope { companyId: string; uid: string; }
export interface ReceiptInput { reference: string; amountUsdt: string; }
export interface TransferInput { details: TransferDetails; amountUsd: string; }
export interface IssueInput { draftId: string; binance: ReceiptInput[]; transfer?: TransferInput; }
export type PreviewReceipt = ReceiptInput & { usdCents: number };
export type PreviewVerification = { ok: true; receipt: PreviewReceipt } | { ok: false; error: string };
export type PreviewIssue = { ok: true; number: string; duplicateRetry?: boolean } | { ok: false; error: string };

export const previewCompany = MAKD_CREDIT_COMPANY_ID;
export const previewScope = { companyId: previewCompany, uid: 'synthetic-cashier' };
export const previewPriceCents = 5500;
export const previewUsdtUsdRate = '1.00'; // SIMULATION ONLY; never infer parity in real accounting.
const now = Date.parse('2026-12-23T22:00:00Z');
const receiptRows = [
  { transactionId: 'SIM-FULL-55', amount: '55.00000000' },
  { transactionId: 'SIM-PARTIAL-22', amount: '22.00000000' },
  { transactionId: 'SIM-SECOND-55', amount: '55.00000000' },
  { transactionId: 'SIM-STOCK-FAIL-55', amount: '55.00000000' },
].map(row=>({...row,currency:'USDT',orderType:'C2C',transactionTime:now-1000,receiverInfo:{binanceId:'9999999'}}));
const env = {
  NEXOSS_BINANCE_PAY_PILOT_ENABLED:'true',MAKD_BINANCE_PAY_API_KEY:'fixture-key',
  MAKD_BINANCE_PAY_API_SECRET:'fixture-secret',MAKD_BINANCE_PAY_RECEIVER_UID:'9999999',
};
const fixtureFetch: typeof fetch = async () => new Response(JSON.stringify({code:'000000',success:true,data:receiptRows}));
const error = (message:string) => ({ok:false as const,error:message});
const authorized = (scope:PreviewScope) => scope.companyId === previewCompany && scope.uid === previewScope.uid;

const asCents = (v:string) => /^\d{1,6}(?:\.\d{1,2})?$/.test(v)
  ? Math.round(Number(v)*100) : 0;
type DB = {
  exec(sql:string):Promise<unknown>;
  query(sql:string,params?:unknown[]):Promise<{rows:any[]}>;
  transaction<T>(fn:(client:DB)=>Promise<T>):Promise<T>;
  close():Promise<void>;
};
export class SyntheticBinanceCheckout {
  private constructor(private db:DB){}
  static async create(db:DB){
    await db.exec(`
      CREATE TABLE invoice_sequences(id text PRIMARY KEY,last_number integer NOT NULL,checkout_id text,checkout_invoice text,updated_at timestamptz);
      CREATE TABLE invoice_checkout_cancelled(id text PRIMARY KEY);
      CREATE TABLE sales_transactions(id varchar(64) PRIMARY KEY,numero_factura text UNIQUE,total_usd numeric NOT NULL,pagos jsonb NOT NULL,
        request_hash text NOT NULL,estado text DEFAULT 'completada');
      CREATE TABLE shoe_products(id text PRIMARY KEY,stock integer NOT NULL CHECK (stock>=0));
      INSERT INTO shoe_products VALUES('synthetic-shoe',3);
    `);
    await db.exec(MN_RECTIFICATION_SCHEMA);
    await db.exec(INVOICE_CHECKOUT_FUNCTION);
    await db.exec(BINANCE_PAY_CLAIMS_SCHEMA);
    return new SyntheticBinanceCheckout(db);
  }
  private async check(scope:PreviewScope,input:ReceiptInput):Promise<VerifiedBinancePayReceipt|null>{
    if(!authorized(scope)) return null;
    const result = await verifyBinancePayReceipt({...scope,role:'cashier',industryTemplate:'footwear'},
      {transactionId:input.reference,amountUsdt:input.amountUsdt},{env,companyPolicy:syntheticPolicy(now,previewUsdtUsdRate,env.MAKD_BINANCE_PAY_RECEIVER_UID,env.MAKD_BINANCE_PAY_API_KEY),now:()=>now,fetchImpl:fixtureFetch});
    return result.ok ? result.receipt : null;
  }
  async verify(scope:PreviewScope,input:ReceiptInput):Promise<PreviewVerification>{
    if(!authorized(scope))return error('Empresa o caja no autorizada.');
    const receipt=await this.check(scope,input);
    if(!receipt)return error('Referencia o importe no confirmado en la simulación.');
    if((await this.db.query('SELECT 1 FROM nexoss_binance_pay_claims WHERE transaction_id=$1',[receipt.transactionId])).rows.length)
      return error('La referencia ya fue utilizada en una factura de prueba.');
    return {ok:true,receipt:{reference:receipt.transactionId,amountUsdt:receipt.amountUsdt,usdCents:Number(receipt.usdEquivalentCents)}};
  }
  async issue(scope:PreviewScope,input:IssueInput):Promise<PreviewIssue>{
    if(!authorized(scope)||!INVOICE_CHECKOUT_UUID.test(input.draftId)||!Array.isArray(input.binance)||!input.binance.length||
       input.binance.length>4)return error('Borrador o empresa no válidos.');
    // No browser proof/flags accepted. Derive totals and proof from independent fixture data.
    const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
    try{
      return await this.db.transaction(async tx=>{
        const [existing]=(await tx.query('SELECT numero_factura, request_hash FROM sales_transactions WHERE id=$1',[input.draftId])).rows;
        if(existing)return existing.request_hash===hash ? {ok:true,number:existing.numero_factura,duplicateRetry:true} : error('Borrador emitido con otros datos.');
        const unique=new Set<string>(), receipts:VerifiedBinancePayReceipt[]=[];
        for(const request of input.binance){
          const proof=await this.check(scope,request);
          if(!proof||unique.has(proof.transactionId))return error('Pago no verificado o repetido en el borrador.');
          unique.add(proof.transactionId);
          receipts.push(proof);
        }
        let transfer:SalePayment|null=null;
        if(input.transfer){
          const t=input.transfer;
          if(t.details.currency!=='USD')return error('La transferencia de esta simulación debe estar en USD.');
          transfer=buildSaleTransfer(randomUUID(),t.details,asCents(t.amountUsd)/100,1);
          if(!transfer)return error('Completa los datos de la otra transferencia.');
        }
        const cryptoAmount=receipts.reduce((sum,r)=>sum+Number(r.usdEquivalentCents),0);
        // Preserve USDT as a distinct asset. Use a separate explicitly synthetic equivalent
        // for existing USD arithmetic; never send a fabricated USD payment to production.
        const amountPaid=cryptoAmount+(transfer?Math.round(transfer.monto_equivalente_usd*100):0);
        if(amountPaid!==previewPriceCents)return error('El cobro debe cubrir exactamente el total USD de prueba.');
        if(transfer&&validateSaleTransfers([transfer,...receipts.map(r=>({cuenta:'Binance Pay (simulado)',monto_equivalente_usd:Number(r.usdEquivalentCents)/100}))],previewPriceCents/100,1,'contado'))
          return error('Los cobros mixtos no cuadran.');
        if(!validateSaleTotals({items:[{cantidad:1,precio_unitario:55,costo_unitario:20,subtotal:55}],subtotal_usd:55,total_usd:55,total_bs:55,tasa_cambio:1,
          costo_total_usd:20,ganancia_neta_usd:35}).ok)return error('El total no coincide con la venta de prueba.');
        const payments=receipts.map(receipt=>({method:'binance-pay',asset:'USDT',amount:receipt.amountUsdt,
          usdEquivalent:(Number(receipt.usdEquivalentCents)/100).toFixed(2),conversionFixture:previewUsdtUsdRate,reference:receipt.transactionId}));
        // Claim first, then issue + stock, all in SAME transaction. Throws, not error return, after first write.
        for(const proof of receipts) await tx.query(BINANCE_PAY_CLAIM_INSERT,[...binancePayClaimParameters(proof,input.draftId,scope.companyId)]);
        const [saved]=(await tx.query(`INSERT INTO sales_transactions(id,numero_factura,total_usd,pagos,request_hash)
          VALUES ($1::text,(SELECT invoice FROM nexoss_invoice_checkout('MK',$1::text,'issue-direct',NULL)),55,$2::jsonb,$3) RETURNING numero_factura`,
          [input.draftId,JSON.stringify([...payments,...(transfer?[transfer]:[])]),hash])).rows;
        const stock=(await tx.query("UPDATE shoe_products SET stock=stock-1 WHERE id='synthetic-shoe' AND stock>0 RETURNING stock")).rows;
        if(stock.length!==1)throw Error('STOCK');
        return {ok:true,number:saved.numero_factura};
      });
    }catch(e){
      if((e as {code?:string})?.code==='23505')return error('Referencia ya utilizada; la factura de prueba no fue emitida.');
      return error('Emisión de prueba rechazada; no se guardó ningún cambio.');
    }
  }
  async snapshot(){
    const [stock]=(await this.db.query("SELECT stock FROM shoe_products")).rows;
    const sales=(await this.db.query('SELECT numero_factura,pagos,total_usd FROM sales_transactions ORDER BY numero_factura')).rows;
    const claims=(await this.db.query('SELECT transaction_id,amount_cents FROM nexoss_binance_pay_claims ORDER BY transaction_id')).rows;
    const [sequence]=(await this.db.query("SELECT last_number FROM invoice_sequences WHERE id='MK'")).rows;
    return {stock:stock.stock,sales,claims,lastNumber:sequence?.last_number??0};
  }
  async close(){await this.db.close();}
}

/** Local test-only POS payment preview. Not imported by Vite or server.
 * All data and the exchange rate are visibly synthetic.
 */
import React,{useEffect,useRef,useState} from 'react';
import { SaleBankTransferFields } from '../../src/components/pos/SaleBankTransferFields';
import type { TransferDetails } from '../../src/domain/saleBankTransfer';
import type { IssueInput,PreviewIssue,PreviewReceipt,PreviewScope,PreviewVerification,ReceiptInput } from './fixture';
import { previewCompany,previewPriceCents,previewScope,previewUsdtUsdRate } from './fixture';

export interface PreviewBackend {
  verify(scope:PreviewScope,input:ReceiptInput):Promise<PreviewVerification>;
  issue(scope:PreviewScope,input:IssueInput):Promise<PreviewIssue>;
}
const usd=(cents:number)=>'$'+(cents/100).toFixed(2);
const transferEmpty:TransferDetails={bank:'',reference:'',currency:'USD'};
const amountCents=(v:string)=>/^\d{1,6}(?:\.\d{1,2})?$/.test(v)?Math.round(Number(v)*100):0;

function Draft({backend,scope,draftId,onIssued,onIssueState}:{backend:PreviewBackend;scope:PreviewScope;draftId:string;onIssued:(number:string)=>void;onIssueState:(busy:boolean)=>void}){
  const [reference,setReference]=useState(''),[amount,setAmount]=useState('');
  const [receipts,setReceipts]=useState<PreviewReceipt[]>([]);
  const [transferOn,setTransferOn]=useState(false),[transfer,setTransfer]=useState<TransferDetails>(transferEmpty),[transferAmount,setTransferAmount]=useState('');
  const [status,setStatus]=useState(''),[busy,setBusy]=useState(false);
  const pending=useRef(false),alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const enabled=scope.companyId===previewCompany&&scope.uid===previewScope.uid;
  const transferCents=transferOn&&transfer.currency==='USD'?amountCents(transferAmount):0;
  const received=receipts.reduce((sum,p)=>sum+p.usdCents,0);
  const remaining=previewPriceCents-received-transferCents;
  async function verify(){
    if(!enabled||pending.current)return;
    if(receipts.some(p=>p.reference===reference)){setStatus('Referencia ya agregada.');return;}
    pending.current=true;setBusy(true);setStatus('Consultando pago de prueba…');
    try{
      const result=await backend.verify(scope,{reference,amountUsdt:amount});
      if(!alive.current)return;
      if(result.ok===false){setStatus(result.error);return;}
      if(result.receipt.usdCents>remaining){setStatus('El pago supera el saldo de prueba.');return;}
      setReceipts(old=>[...old,result.receipt]);setReference('');setAmount('');
      setStatus('USDT verificados en simulación. Sin emitir ni descontar stock.');
    }catch{if(alive.current)setStatus('No se pudo verificar el pago de prueba.');}
    finally{pending.current=false;if(alive.current)setBusy(false);}
  }
  async function issue(){
    if(!enabled||pending.current||remaining!==0||!receipts.length)return;
    pending.current=true;setBusy(true);onIssueState(true);setStatus('Emitiendo SOLO en la base de prueba…');
    try{
      const result=await backend.issue(scope,{draftId,binance:receipts.map(({reference,amountUsdt})=>({reference,amountUsdt})),
        ...(transferOn?{transfer:{details:transfer,amountUsd:transferAmount}}:{})});
      if(!alive.current)return;
      if(result.ok===false){setStatus(result.error);return;}
      onIssued(result.number);
    }catch{if(alive.current)setStatus('No se confirmó la emisión de prueba.');}
    finally{pending.current=false;onIssueState(false);if(alive.current)setBusy(false);}
  }
  if(!enabled)return <p role="alert">Binance Pay de prueba no disponible para esta empresa o caja.</p>;
  return <section className="rounded-xl border p-3">
    <h2>Factura sin emitir (simulación)</h2><p>Total de prueba: {usd(previewPriceCents)} USD</p>
    <fieldset disabled={busy}>
      <legend>Verificar Binance Pay de prueba</legend>
      <label>ID de transacción <input aria-label="ID de transacción" value={reference} onChange={e=>setReference(e.target.value)}/></label>
      <label>Importe USDT <input aria-label="Importe USDT" inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
      <button type="button" onClick={verify} disabled={!reference||!amount||remaining<=0}>Verificar pago simulado</button>
      <ul aria-label="USDT verificados">{receipts.map(p=><li key={p.reference}>{p.reference} · {p.amountUsdt} USDT · equivalente ficticio {usd(p.usdCents)} USD
        <button onClick={()=>setReceipts(old=>old.filter(r=>r.reference!==p.reference))}>Quitar {p.reference}</button></li>)}</ul>
      <label><input type="checkbox" checked={transferOn} onChange={e=>{setTransferOn(e.target.checked);setTransfer(transferEmpty);setTransferAmount('');}}/> Añadir transferencia para cobro mixto</label>
      {transferOn&&<>
        <SaleBankTransferFields value={transfer} onChange={setTransfer} banks={['Banco sintético']}/>
        <label>Importe de transferencia USD <input aria-label="Importe de transferencia USD" value={transferAmount} onChange={e=>setTransferAmount(e.target.value)}/></label>
      </>}
      <p aria-label="Saldo USD">Saldo de prueba: {usd(remaining)} USD</p>
      <button type="button" onClick={issue} disabled={remaining!==0||receipts.length===0||(transferOn&&(!transfer.bank||!transfer.reference||!transferCents))}>Emitir factura simulada</button>
    </fieldset>
    <p role="status">{status}</p>
  </section>;
}

export function BinancePayPreview({backend,initialScope=previewScope}:{backend:PreviewBackend;initialScope?:PreviewScope}){
  const [scope,setScope]=useState(initialScope);
  const [draft,setDraft]=useState(()=>crypto.randomUUID());
  const [issued,setIssued]=useState('');
  const [issuing,setIssuing]=useState(false);
  function reset(next=scope){setScope(next);setDraft(crypto.randomUUID());}
  return <main>
    <h1>LABORATORIO NEXOSS · SIN VALIDEZ FISCAL · SOLO PRUEBAS</h1>
    <p>Conversión ficticia {previewUsdtUsdRate} USD por USDT. No es una cotización ni un pago acreditado.</p>
    <button disabled={issuing} onClick={()=>reset()}>Nueva venta de prueba</button>
    <button disabled={issuing} onClick={()=>reset({...previewScope,companyId:'other-synthetic-tenant'})}>Cambiar empresa</button>
    <button disabled={issuing} onClick={()=>reset(previewScope)}>Volver a MAKD sintético</button>
    <p aria-label="Última factura de prueba">{issued}</p>
    <Draft key={draft} backend={backend} scope={scope} draftId={draft} onIssueState={setIssuing} onIssued={number=>{setIssued(number);reset();}}/>
  </main>;
}

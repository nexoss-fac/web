/** Unmounted component: designed only for read-only preview, cannot apply a
 * payment to an invoice. No fetch endpoint is embedded in the production UI.
 */
import React,{useEffect,useRef,useState} from 'react';
import {parseBinancePayPreviewInput,type BinancePayPreviewInput,type BinancePayPreviewResult} from '../../domain/binancePayPreview';

type Props={scopeKey:string;enabled:boolean;requestPreview:(input:BinancePayPreviewInput)=>Promise<BinancePayPreviewResult>};
function Form({requestPreview}:Pick<Props,'requestPreview'>){
  const [transactionId,setId]=useState(''),[amountUsdt,setAmount]=useState('');
  const [result,setResult]=useState<BinancePayPreviewResult|null>(null),[busy,setBusy]=useState(false);
  const active=useRef(true),pending=useRef(false);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  async function verify(){
    const input=parseBinancePayPreviewInput({transactionId,amountUsdt});
    if(!input||pending.current)return;
    pending.current=true;setBusy(true);setResult(null);
    try{
      const value=await requestPreview(input);
      if(!active.current)return;
      // Never permit a mismatched observation or a payment authorization.
      if(value.applyAllowed!==false||(value.ok===true&&(value.status!=='OBSERVED_ONLY'||value.transactionId!==input.transactionId||Number(value.amountUsdt)!==Number(input.amountUsdt))))
        setResult({ok:false,applyAllowed:false,code:'INVALID_RESPONSE',message:'La respuesta no corresponde a la consulta.'});
      else setResult(value);
    }catch{if(active.current)setResult({ok:false,applyAllowed:false,code:'UNAVAILABLE',message:'No se pudo completar la consulta.'});}
    finally{pending.current=false;if(active.current)setBusy(false);}
  }
  return <section className="rounded-xl border border-indigo-200 p-3">
    <h3 className="font-semibold">Binance Pay · consulta de solo lectura</h3>
    <p className="text-sm">No agrega el pago a la factura ni consume la referencia.</p>
    <fieldset disabled={busy}>
      <label className="block text-sm">ID de transacción
        <input className="block w-full rounded border p-2" value={transactionId} maxLength={128} onChange={e=>{setId(e.target.value);setResult(null);}} autoComplete="off"/>
      </label>
      <label className="block text-sm">Importe USDT
        <input className="block w-full rounded border p-2" value={amountUsdt} maxLength={13} inputMode="decimal" onChange={e=>{setAmount(e.target.value);setResult(null);}}/>
      </label>
      <button type="button" disabled={!parseBinancePayPreviewInput({transactionId,amountUsdt})||busy} onClick={verify}>Consultar pago</button>
    </fieldset>
    {result?.ok===true&&<p role="status">Recepción observada: {result.amountUsdt} USDT. Valoración aprobada: {result.usdEquivalent} USD ({result.usdPerUsdt} USD/USDT). Aún no aplicado.</p>}
    {result?.ok===false&&<p role="alert">{result.message}</p>}
  </section>;
}
export function BinancePayReadonlyPreview(props:Props){
  // Scope key must identify authenticated company + user + draft. Changing it
  // discards the previous input/result and any in-flight observation.
  return props.enabled&&props.scopeKey?<Form key={props.scopeKey} requestPreview={props.requestPreview}/>:null;
}

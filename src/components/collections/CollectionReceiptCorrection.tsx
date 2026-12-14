import {useRef,useState} from 'react';
import {formatVatBs,vatAmountCents} from './vatReceiptDraft';
import {paymentUsdCents} from './paymentReceiptDraft';

const usd=(cents:number)=>'US$ '+(cents/100).toLocaleString('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2});
export function CollectionReceiptCorrection({record,remaining,onCorrect,onCancel}:{
  record:{amountBs:string;amountUsd:string;rate:string;day:string;reference:string};
  remaining:number;onCorrect:(newBs:string,reason:string,requestId:string)=>Promise<void>;onCancel:()=>void;
}){
  const [amount,setAmount]=useState(''),[reason,setReason]=useState(''),[approved,setApproved]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const attempt=useRef<string|null>(null),running=useRef(false);
  const old=vatAmountCents(record.amountBs),next=vatAmountCents(amount), nextUsd=paymentUsdCents(amount,record.rate);
  const oldUsd=Math.round(Number(record.amountUsd)*100);
  const balance=nextUsd===null?null:Math.round(remaining*100)+oldUsd-nextUsd;
  const valid=old!==null&&next!==null&&next!==old&&nextUsd!==null&&nextUsd>0&&balance!==null&&balance>=0;
  const reset=()=>{setApproved(false);attempt.current=null;};
  return <form className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3" onSubmit={async e=>{
    e.preventDefault();if(!valid||!approved||reason.trim().length<12||running.current)return;
    running.current=true;setBusy(true);setError('');attempt.current??=crypto.randomUUID();
    try{await onCorrect((next!/100).toFixed(2),reason.trim(),attempt.current);}
    catch(err){setError(err instanceof Error?err.message:'No se confirmó la rectificación.');}
    finally{running.current=false;setBusy(false);}
  }}>
    <h4 className="font-bold">Rectificar el importe del mismo abono</h4>
    <p>{record.day} · Ref. {record.reference} · Original: {formatVatBs(old||0)} ({usd(oldUsd)})</p>
    <p>Se conservan el comprobante, la referencia, la fecha y la tasa del pago.</p>
    <fieldset disabled={busy} className="space-y-2">
      <label className="block">Nuevo importe total del abono en Bs
        <input required inputMode="decimal" maxLength={24} className="block w-full rounded border p-2" value={amount} onChange={e=>{setAmount(e.target.value);reset();}}/>
      </label>
      <label className="block">Motivo de la rectificación
        <textarea required minLength={12} maxLength={450} className="block w-full rounded border p-2" value={reason} onChange={e=>{setReason(e.target.value);reset();}}/>
      </label>
      {balance!==null&&nextUsd!==null&&<p>{balance<0?'El nuevo importe supera el saldo.':'Nuevo abono: '+usd(nextUsd)+' · Saldo resultante: '+usd(balance)}</p>}
      <label className="flex items-start gap-2"><input type="checkbox" checked={approved} onChange={e=>setApproved(e.target.checked)}/>Revisé el comprobante original y apruebo reemplazar el importe, sin crear otro abono.</label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="rounded border bg-amber-700 px-3 py-1 text-white disabled:opacity-40" disabled={!valid||!approved||reason.trim().length<12}>Confirmar rectificación</button>
        <button type="button" className="rounded border bg-white px-3 py-1" onClick={onCancel}>Cancelar</button>
      </div>
    </fieldset>
    {error&&<p role="alert" className="text-rose-700">{error}</p>}
  </form>;
}

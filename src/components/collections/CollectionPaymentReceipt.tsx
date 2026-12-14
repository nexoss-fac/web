import {useEffect,useRef,useState} from 'react';
import {useStore} from '../../context/StoreContext';
import {getTodayVenezuela} from '../../utils/dateUtils';
import {formatVatBs,vatAmountCents} from './vatReceiptDraft';
import {CollectionReceiptCorrection} from './CollectionReceiptCorrection';
import type {LexxPaymentDraft} from './lexxPaymentDraft';
import {exactPaymentRate,normalizePaymentRate,paymentUsdCents} from './paymentReceiptDraft';

const route='/api/collections/payment-receipts';
type Stored={invoice?:string;id:string;reference:string;amountBs:string;amountUsd:string;rate:string;day:string;rateSource:string};
const input='mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-2 text-sm';
const usd=(cents:number)=>'US$ '+(cents/100).toLocaleString('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2});

function file64(file:File){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error('No se pudo leer el comprobante.'));
    reader.onload=()=>typeof reader.result==='string'?resolve(reader.result.split(',')[1]||''):reject(new Error('No se pudo leer el comprobante.'));
    reader.readAsDataURL(file);
  });
}

export function CollectionPaymentReceipt({companyId,saleId,invoice,remaining,onSaved,initial,historyOnly=false}:{
  companyId:string;saleId:string;invoice:string;remaining:number;onSaved:(remaining:number)=>void;initial?:{file:File;draft:LexxPaymentDraft};historyOnly?:boolean;
}){
  const {historicalRates,bcvInfo}=useStore();
  const suggestedDay=initial?.draft.day && initial.draft.day<=getTodayVenezuela()?initial.draft.day:'';
  const [day,setDay]=useState(suggestedDay);
  const [amount,setAmount]=useState(initial?.draft.amount||'');
  const [rate,setRate]=useState(()=>exactPaymentRate(suggestedDay,bcvInfo,historicalRates));
  const [source,setSource]=useState<'manual'|'recorded'>(()=>exactPaymentRate(suggestedDay,bcvInfo,historicalRates)?'recorded':'manual');
  const [ref,setRef]=useState(initial?.draft.ref||'');
  const [method,setMethod]=useState<string>(initial?.draft.method||'Transferencia');
  const [file,setFile]=useState<File|null>(initial?.file||null);
  const [reviewed,setReviewed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [history,setHistory]=useState<Stored[]>([]);
  const [correcting,setCorrecting]=useState<Stored|null>(null);
  const [canCorrect,setCanCorrect]=useState(false);
  const [serial,setSerial]=useState(0);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const form=useRef<HTMLFormElement>(null);
  const submitLock=useRef(false);
  const cents=paymentUsdCents(amount,rate),capacity=Math.max(0,Math.round(Number(remaining)*100));
  const tooMuch=cents!==null&&cents>capacity;
  const headers={'X-Company-Id':companyId};
  useEffect(()=>{
    const controller=new AbortController();
    fetch(route+'?saleId='+encodeURIComponent(saleId),{headers:{'X-Company-Id':companyId},cache:'no-store',signal:controller.signal})
      .then(async r=>{if(!r.ok)throw Error();const v=await r.json();if(!controller.signal.aborted){setHistory(v.data||[]);setCanCorrect(v.canCorrect===true);}})
      .catch(()=>{if(!controller.signal.aborted)setError('No se pudo consultar el historial de comprobantes.');});
    return ()=>controller.abort();
  },[companyId,saleId,serial]);
  const reset=()=>{
    form.current?.reset();setDay('');setAmount('');setRate('');setSource('manual');setRef('');setMethod('Transferencia');
    setFile(null);setReviewed(false);setError('');
  };
  const submit=async(e:React.FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    const bs=vatAmountCents(amount),actualRate=normalizePaymentRate(rate);
    if(submitLock.current||!file||bs===null||!actualRate||!reviewed||tooMuch||cents===null||cents<=0) return;
    submitLock.current=true;setBusy(true);setError('');setNotice('');
    try{
      const data=await file64(file);
      const r=await fetch(route,{method:'POST',headers:{...headers,'Content-Type':'application/json'},
        body:JSON.stringify({saleId,day,amountBs:(bs/100).toFixed(2),rate:actualRate,rateSource:source,reference:ref,method,
          reviewed:true,file:data,fileName:file.name})});
      const result=await r.json();
      if(!r.ok) throw new Error(result.error||'No se pudo conciliar el abono.');
      setNotice(result.duplicate?'Ya estaba registrado. No se descontó otra vez.':
        'Abono registrado. Saldo restante: '+usd(Math.round(Number(result.remaining)*100))+'.');
      reset();setSerial(v=>v+1);onSaved(Number(result.remaining));
    }catch(e){setError(e instanceof Error?e.message:'No se pudo conciliar el abono.');}
    finally{submitLock.current=false;setBusy(false);}
  };
  const download=async(id:string)=>{
    try{await downloadReceipt(companyId,id);}
    catch{setError('No se pudo descargar el comprobante.');}
  };
  return <section className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
    <h3 className="font-semibold">Recibo de pago y conciliación · {invoice}</h3>
    {capacity>0&&!historyOnly&&!correcting&&<form ref={form} onSubmit={submit} className="space-y-2">
      <fieldset disabled={busy} className="grid gap-2 sm:grid-cols-2">
        <label className="text-sm font-semibold">Fecha del pago<input className={input} type="date" required max={getTodayVenezuela()} value={day} onChange={e=>{
          const date=e.currentTarget.value;const exact=exactPaymentRate(date,bcvInfo,historicalRates);
          setDay(date);setRate(exact);setSource(exact?'recorded':'manual');setReviewed(false);
        }}/></label>
        <label className="text-sm font-semibold">Monto recibido en Bs<input required className={input} inputMode="decimal" maxLength={24} value={amount} onChange={e=>{setAmount(e.currentTarget.value);setReviewed(false);}}/></label>
        <label className="text-sm font-semibold">Tasa de la fecha del pago (Bs/USD)
          <input required className={input} inputMode="decimal" maxLength={15} value={rate}
            onChange={e=>{setRate(e.currentTarget.value);setSource('manual');setReviewed(false);}}/>
          <span className="text-xs font-normal text-slate-600">{day?(source==='recorded'?'Sugerencia registrada para esa fecha. Verifica antes de aplicar.':
            'Introduce la tasa verificada para esa fecha. No se sustituye por la de hoy.'):'Primero indica la fecha del comprobante.'}</span>
        </label>
        <label className="text-sm font-semibold">Referencia del pago<input className={input} required minLength={3} maxLength={80} value={ref} onChange={e=>{setRef(e.currentTarget.value);setReviewed(false);}}/></label>
        <label className="text-sm font-semibold">Método del pago
          <select className={input} value={method} onChange={e=>{setMethod(e.currentTarget.value);setReviewed(false);}}>
            <option>Transferencia</option><option>Pago Móvil</option><option>Punto de Venta</option><option>Efectivo Bs</option>
          </select>
        </label>
        <label className="text-sm font-semibold">Recibo de pago (PDF, JPG o PNG)
          <input className={input} type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" required={!file} onChange={e=>{
            const f=e.currentTarget.files?.[0];setFile(null);setReviewed(false);setError('');
            if(!f)return;
            if(f.size>0&&f.size<=5*1024*1024&&/\.(pdf|jpe?g|png)$/i.test(f.name))setFile(f);
            else setError('Adjunta un PDF, JPG o PNG de hasta 5 MB.');
          }}/>{file&&<span className="block break-all text-xs">Adjunto: {file.name}</span>}
        </label>
      </fieldset>
      {cents!==null&&cents>0&&<p className="text-sm">Equivalente: <strong>{usd(cents)}</strong> · {tooMuch?'Supera el saldo pendiente.':<>Saldo después del abono: <strong>{usd(capacity-cents)}</strong></>}</p>}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.currentTarget.checked)}/>
        Verifiqué el recibo, la fecha, la tasa y el monto recibido.
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="rounded bg-emerald-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
          disabled={busy||!reviewed||!file||!day||!ref||cents===null||cents<=0||tooMuch}>{busy?'Registrando…':'Registrar y conciliar abono'}</button>
        <button type="button" disabled={busy} className="rounded border bg-white px-3 py-2 text-sm" onClick={()=>{reset();setNotice('');}}>Limpiar borrador</button>
      </div>
    </form>}
    {error&&<p role="alert" className="text-sm text-rose-700">{error}</p>}
    {notice&&<p role="status" className="text-sm text-emerald-900">{notice}</p>}
    <div className="text-sm"><strong>Comprobantes guardados</strong>
      {!history.length&&<p>No hay recibos de pago adjuntos.</p>}
      {history.map(p=><p key={p.id} className="mt-1">
        {p.day} · Ref. {p.reference} · {formatVatBs(vatAmountCents(p.amountBs)||0)} · {usd(Math.round(Number(p.amountUsd)*100))}{' '}
        <button type="button" className="text-indigo-700 underline" onClick={()=>void download(p.id)}>Recibo privado</button>
        {historyOnly&&canCorrect&&!correcting&&<button type="button" className="ml-2 text-indigo-700 underline" onClick={()=>{setNotice('');setCorrecting(p);}}>Rectificar importe</button>}
      </p>)}
      {historyOnly&&canCorrect&&correcting&&<CollectionReceiptCorrection record={correcting} remaining={remaining}
        onCancel={()=>setCorrecting(null)} onCorrect={async(newBs,reason,requestId)=>{
          const oldBs=vatAmountCents(correcting.amountBs);
          if(oldBs===null)throw new Error('No se pudo verificar el importe original.');
          const r=await fetch(route+'/'+encodeURIComponent(correcting.id)+'/correct-amount',{method:'POST',
            headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({saleId,oldBs:(oldBs/100).toFixed(2),newBs,reason,requestId,reviewed:true})});
          const result=await r.json();
          if(!r.ok||!Number.isFinite(Number(result.remaining)))throw new Error(result.error||'No se confirmó la rectificación.');
          setNotice('Abono rectificado sin duplicarlo. Saldo restante: '+usd(Math.round(Number(result.remaining)*100))+'.');
          setCorrecting(null);setSerial(v=>v+1);onSaved(Number(result.remaining));
        }}/>}

    </div>
  </section>;
}

async function downloadReceipt(companyId:string,id:string) {
  const r=await fetch(route+'/'+encodeURIComponent(id)+'/file',{headers:{'X-Company-Id':companyId},cache:'no-store'});
  if(!r.ok) throw Error();
  const f=await r.blob();const url=URL.createObjectURL(f);const a=document.createElement('a');a.href=url;
  a.download='comprobante-de-pago.'+(f.type==='application/pdf'?'pdf':f.type==='image/png'?'png':'jpg');
  a.click();setTimeout(()=>URL.revokeObjectURL(url),30_000);
}

export function CollectionPaymentReceiptArchive({companyId}:{companyId:string}) {
  const [invoice,setInvoice]=useState('');
  const [found,setFound]=useState<Stored[]|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  return <details className="rounded-xl border border-slate-200 bg-white p-3">
    <summary className="cursor-pointer text-sm font-semibold">Buscar recibos de pago guardados</summary>
    <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={async e=>{
      e.preventDefault();setError('');setFound(null);setBusy(true);
      try{
        const r=await fetch(route+'/archive?invoice='+encodeURIComponent(invoice),{headers:{'X-Company-Id':companyId},cache:'no-store'});
        const data=await r.json();if(!r.ok)throw Error(data.error);
        setFound(data.data||[]);
      }catch(e){setError(e instanceof Error&&e.message?e.message:'No se pudieron buscar los recibos.');}
      finally{setBusy(false);}
    }}>
      <label className="text-sm font-semibold">Número exacto de factura
        <input required className={input} placeholder="Ej. MK-000104" maxLength={59} value={invoice} onChange={e=>{setInvoice(e.currentTarget.value);setFound(null);}} /></label>
      <button type="submit" className="rounded border px-3 py-2 text-sm" disabled={busy}>{busy?'Buscando…':'Buscar recibos'}</button>
    </form>
    {error&&<p role="alert" className="mt-1 text-sm text-rose-700">{error}</p>}
    {found?.length===0&&<p className="mt-1 text-sm">No hay recibos de pago adjuntos a esa factura.</p>}
    {found?.map(p=><p className="mt-1 text-sm" key={p.id}>{p.invoice} · {p.day} · Ref. {p.reference} · {formatVatBs(vatAmountCents(p.amountBs)||0)}{' '}
      <button type="button" className="text-indigo-700 underline" onClick={()=>void downloadReceipt(companyId,p.id).catch(()=>setError('No se pudo descargar el comprobante.'))}>Recibo privado</button>
    </p>)}
  </details>;
}

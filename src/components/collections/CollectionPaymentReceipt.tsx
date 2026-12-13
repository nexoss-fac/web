import {useEffect,useRef,useState} from 'react';
import {useStore} from '../../context/StoreContext';
import {getTodayVenezuela} from '../../utils/dateUtils';
import {formatVatBs,vatAmountCents} from './vatReceiptDraft';
import {exactPaymentRate,looksLikeVatRetentionFile,normalizePaymentRate,paymentUsdCents} from './paymentReceiptDraft';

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

export function CollectionPaymentReceipt({companyId,saleId,invoice,remaining,onSaved}:{
  companyId:string;saleId:string;invoice:string;remaining:number;onSaved:()=>void;
}){
  const {historicalRates,bcvInfo}=useStore();
  const [day,setDay]=useState('');
  const [amount,setAmount]=useState('');
  const [rate,setRate]=useState('');
  const [source,setSource]=useState<'manual'|'recorded'>('manual');
  const [ref,setRef]=useState('');
  const [method,setMethod]=useState('Transferencia');
  const [file,setFile]=useState<File|null>(null);
  const [reviewed,setReviewed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [reading,setReading]=useState(false);
  const [readNote,setReadNote]=useState('');
  const [history,setHistory]=useState<Stored[]>([]);
  const [serial,setSerial]=useState(0);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const form=useRef<HTMLFormElement>(null);
  const submitLock=useRef(false);
  const scanId=useRef(0);
  const methodEdited=useRef(false);
  const suggested=useRef<Partial<Record<'day'|'amount'|'ref'|'rate'|'method',string>>>({});
  useEffect(()=>()=>{scanId.current++;},[companyId,saleId]);
  const cents=paymentUsdCents(amount,rate),capacity=Math.max(0,Math.round(Number(remaining)*100));
  const tooMuch=cents!==null&&cents>capacity;
  const headers={'X-Company-Id':companyId};
  useEffect(()=>{
    const controller=new AbortController();
    fetch(route+'?saleId='+encodeURIComponent(saleId),{headers:{'X-Company-Id':companyId},cache:'no-store',signal:controller.signal})
      .then(async r=>{if(!r.ok)throw Error();const v=await r.json();if(!controller.signal.aborted)setHistory(v.data||[]);})
      .catch(()=>{if(!controller.signal.aborted)setError('No se pudo consultar el historial de comprobantes.');});
    return ()=>controller.abort();
  },[companyId,saleId,serial]);
  const reset=()=>{
    scanId.current++;suggested.current={};methodEdited.current=false;setReading(false);setReadNote('');
    form.current?.reset();setDay('');setAmount('');setRate('');setSource('manual');setRef('');setMethod('Transferencia');
    setFile(null);setReviewed(false);setError('');
  };
  const submit=async(e:React.FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    const bs=vatAmountCents(amount),actualRate=normalizePaymentRate(rate);
    if(reading||submitLock.current||!file||bs===null||!actualRate||!reviewed||tooMuch||cents===null||cents<=0) return;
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
      reset();setSerial(v=>v+1);onSaved();
    }catch(e){setError(e instanceof Error?e.message:'No se pudo conciliar el abono.');}
    finally{submitLock.current=false;setBusy(false);}
  };
  const selectReceipt=async(f:File|undefined)=>{
    const request=++scanId.current;
    setFile(null);setReviewed(false);setReading(false);setError('');setReadNote('');setNotice('');
    const previous=suggested.current;
    suggested.current={};
    const keptDay=day===previous.day?'':day;
    const keptAmount=amount===previous.amount?'':amount;
    const keptRef=ref===previous.ref?'':ref;
    const keptRate=rate===previous.rate||!keptDay?'':rate;
    const keptMethod=!methodEdited.current&&method===previous.method?'Transferencia':method;
    setDay(keptDay);setAmount(keptAmount);setRef(keptRef);
    setRate(keptRate);if(!keptRate)setSource('manual');setMethod(keptMethod);
    if(!f)return;
    if(f.size<=0||f.size>5*1024*1024||!/[.](pdf|jpe?g|png)$/i.test(f.name)){
      setError('Adjunta un PDF, JPG o PNG de hasta 5 MB.');return;
    }
    const wrongReceipt='Este archivo parece un comprobante de retención de IVA. Adjunta el recibo bancario del pago; el comprobante fiscal va en Retención de IVA.';
    if(looksLikeVatRetentionFile(f.name)){setError(wrongReceipt);return;}
    setReading(true);
    try{
      const {readPaymentReceipt}=await import('./readPaymentReceipt.ts');
      const result=await readPaymentReceipt(f);
      if(request!==scanId.current)return;
      if(result.kind==='retention'){setError(wrongReceipt);return;}
      if(result.kind==='notCompleted'){setError('El recibo indica que el pago no se completó. Adjunta un comprobante de pago efectivo.');return;}
      setFile(f);
      const {draft}=result;
      const next:typeof suggested.current={};
      if(draft.day&&!keptDay&&draft.day<=getTodayVenezuela()){
        setDay(draft.day);next.day=draft.day;
        const exact=exactPaymentRate(draft.day,bcvInfo,historicalRates);
        if(exact){setRate(exact);setSource('recorded');next.rate=exact;}
      }
      if(draft.amountBs&&!keptAmount){setAmount(draft.amountBs);next.amount=draft.amountBs;}
      if(draft.reference&&!keptRef){setRef(draft.reference);next.ref=draft.reference;}
      if(!methodEdited.current&&draft.method&&draft.method!==keptMethod){setMethod(draft.method);next.method=draft.method;}
      suggested.current=next;
      const conflict=(keptDay&&draft.day&&keptDay!==draft.day)||(keptAmount&&draft.amountBs&&vatAmountCents(keptAmount)!==vatAmountCents(draft.amountBs))||
        (keptRef&&draft.reference&&keptRef.trim().toUpperCase()!==draft.reference);
      setReadNote(conflict?'El recibo no coincide con algún dato que ya escribiste. Revisa los campos antes de registrar.':
        Object.keys(next).length?'Datos sugeridos. Revísalos y completa lo que falte. El abono todavía no está registrado.':
        'No se reconocieron datos suficientes. Verifica que sea un pago efectivo y completa los campos manualmente.');
    }catch(e){
      if(request!==scanId.current)return;
      setFile(f);
      setReadNote(e instanceof Error&&e.message.startsWith('La lectura automática')?e.message:
        'No se pudo leer automáticamente. Verifica el recibo y completa los campos manualmente.');
    }finally{if(request===scanId.current)setReading(false);}
  };
  const download=async(id:string)=>{
    try{await downloadReceipt(companyId,id);}
    catch{setError('No se pudo descargar el comprobante.');}
  };
  return <section className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
    <h3 className="font-semibold">Recibo de pago y conciliación · {invoice}</h3>
    {capacity>0&&<form ref={form} onSubmit={submit} className="space-y-2">
      <fieldset disabled={busy||reading} className="grid gap-2 sm:grid-cols-2">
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
          <select className={input} value={method} onChange={e=>{methodEdited.current=true;setMethod(e.currentTarget.value);setReviewed(false);}}>
            <option>Transferencia</option><option>Pago Móvil</option><option>Punto de Venta</option><option>Efectivo Bs</option>
          </select>
        </label>
        <label className="text-sm font-semibold">Recibo de pago (PDF, JPG o PNG)
          <input className={input} type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" required onChange={e=>void selectReceipt(e.currentTarget.files?.[0])}/>
        </label>
      </fieldset>
      {reading&&<p role="status" className="text-sm text-slate-700">Leyendo comprobante…</p>}
      {readNote&&<p role="status" className="text-sm text-slate-700">{readNote}</p>}
      {cents!==null&&cents>0&&<p className="text-sm">Equivalente: <strong>{usd(cents)}</strong> · {tooMuch?'Supera el saldo pendiente.':<>Saldo después del abono: <strong>{usd(capacity-cents)}</strong></>}</p>}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={reviewed} disabled={busy||reading||!file} onChange={e=>setReviewed(e.currentTarget.checked)}/>
        Verifiqué el recibo, la fecha, la tasa y el monto recibido.
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="rounded bg-emerald-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
          disabled={busy||reading||!reviewed||!file||!day||!ref||cents===null||cents<=0||tooMuch}>{busy?'Registrando…':'Registrar y conciliar abono'}</button>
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
      </p>)}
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

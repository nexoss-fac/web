import { useEffect, useState } from 'react';

type FiledReceipt = { id:string; invoice:string; certificate:string; issuedOn:string; amountBs:string | number };
type Receipt = { id:string; invoice:string; amountUsd:number; remaining:number; duplicate:boolean };
const root = '/api/collections/vat-retentions';

function readPdf(file: File) {
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>typeof reader.result==='string' ? resolve(reader.result) : reject(new Error('No se pudo leer el PDF.'));
    reader.onerror=()=>reject(new Error('No se pudo leer el PDF.'));
    reader.readAsDataURL(file);
  });
}

export function VatRetentionForm({companyId,onSaved}:{companyId:string;onSaved:()=>void}) {
  const [enabled,setEnabled]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [receipt,setReceipt]=useState<Receipt|null>(null);
  const [files,setFiles]=useState<FiledReceipt[]>([]);
  const [filter,setFilter]=useState('');
  const [historyRequest,setHistoryRequest]=useState({invoice:'',serial:0});
  useEffect(()=>{
    const controller=new AbortController();
    fetch(root+'/availability',{signal:controller.signal,headers:{'X-Company-Id':companyId}})
      .then(async r=>{if(r.ok){const v=await r.json();if(!controller.signal.aborted)setEnabled(v.enabled===true);}})
      .catch(()=>undefined);
    return ()=>controller.abort();
  },[companyId]);
  useEffect(()=>{
    if(!enabled) return;
    const controller=new AbortController();
    fetch(root+'?invoice='+encodeURIComponent(historyRequest.invoice),
      {signal:controller.signal,headers:{'X-Company-Id':companyId},cache:'no-store'})
      .then(async r=>{
        if(!r.ok) throw new Error('No se pudo cargar el archivo privado de retenciones.');
        const result=await r.json();
        if(!controller.signal.aborted) setFiles(result.data||[]);
      }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[enabled,companyId,historyRequest]);
  if (!enabled) return null;

  const submit=async(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(busy) return;
    const form=event.currentTarget;
    const data=new FormData(form);
    const file=data.get('pdf');
    setError('');setReceipt(null);
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith('.pdf') || file.size<=0 || file.size>5*1024*1024) {
      setError('Adjunta el PDF original de hasta 5 MB.');return;
    }
    setBusy(true);
    try{
      const pdf=await readPdf(file);
      const response=await fetch(root,{
        method:'POST',headers:{'Content-Type':'application/json','X-Company-Id':companyId},
        body:JSON.stringify({invoice:data.get('invoice'),rif:data.get('rif'),certificate:data.get('certificate'),
          issuedOn:data.get('issuedOn'),amountBs:data.get('amountBs'),invoiceTotalBs:data.get('invoiceTotalBs'),pdf}),
      });
      const result=await response.json();
      if(!response.ok) throw new Error(result.error||'No se pudo registrar la retención.');
      setReceipt(result);form.reset();setFilter('');setHistoryRequest(old=>({invoice:'',serial:old.serial+1}));onSaved();
    }catch(e){setError(e instanceof Error?e.message:'No se pudo registrar la retención.');}
    finally{setBusy(false);}
  };
  const download=async(id:string)=>{
    setError('');
    try {
      const response=await fetch(root+'/'+encodeURIComponent(id)+'/pdf',
        {headers:{'X-Company-Id':companyId}});
      if(!response.ok) throw new Error('No se pudo descargar el comprobante.');
      const url=URL.createObjectURL(await response.blob());
      const anchor=document.createElement('a');anchor.href=url;anchor.download='comprobante-retencion-iva.pdf';anchor.click();
      window.setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch(e){setError(e instanceof Error?e.message:'No se pudo descargar el comprobante.');}
  };
  const input='mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';
  return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <h2 className="font-bold">Registrar retención de IVA recibida</h2>
    <p className="mt-1 text-sm text-slate-600">Usa los datos del comprobante. NEXOSS busca la factura por su número exacto y el RIF del cliente, guarda el PDF en privado y aplica la retención al saldo, sin sumar un cobro.</p>
    <form onSubmit={submit} className="mt-3 space-y-3">
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-semibold">Número de factura<input name="invoice" required maxLength={59} className={input} /></label>
        <label className="text-sm font-semibold">RIF del cliente<input name="rif" required maxLength={22} className={input} /></label>
        <label className="text-sm font-semibold">Número del comprobante<input name="certificate" required maxLength={80} className={input} /></label>
        <label className="text-sm font-semibold">Fecha del comprobante<input name="issuedOn" type="date" required className={input} /></label>
        <label className="text-sm font-semibold">Total de la factura en Bs según el comprobante<input name="invoiceTotalBs" inputMode="decimal" required maxLength={16} className={input} /></label>
        <label className="text-sm font-semibold">Monto retenido en Bs para esta factura<input name="amountBs" inputMode="decimal" required maxLength={16} className={input} /></label>
        <label className="text-sm font-semibold">PDF original<input name="pdf" type="file" accept=".pdf,application/pdf" required className={input} /></label>
      </fieldset>
      <button type="submit" disabled={busy} className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
        {busy?'Verificando…':'Vincular y aplicar al saldo'}
      </button>
    </form>
    {error&&<p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
    {receipt&&<div className="mt-2 text-sm text-emerald-800" role="status">
      <p>{receipt.duplicate?'La retención ya estaba registrada. No se aplicó de nuevo.':'Retención vinculada.'} Factura {receipt.invoice}. Saldo: US$ {Number(receipt.remaining).toFixed(2)}.</p>
      <button type="button" onClick={()=>void download(receipt.id)} className="underline">Descargar comprobante privado</button>
    </div>}
    <form className="mt-4 flex flex-wrap items-end gap-2 border-t pt-3" onSubmit={event=>{
      event.preventDefault();setHistoryRequest(old=>({invoice:filter,serial:old.serial+1}));
    }}>
      <label className="text-sm font-semibold">Comprobantes guardados
        <input value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Buscar por número de factura" className={input} />
      </label>
      <button type="submit" className="rounded border px-3 py-2 text-sm">Buscar</button>
    </form>
    {files.map(file=><p key={file.id} className="mt-2 text-sm">
      {file.invoice} · {file.certificate} · Bs {Number(file.amountBs).toFixed(2)}{' '}
      <button type="button" className="text-indigo-700 underline" onClick={()=>void download(file.id)}>PDF privado</button>
    </p>)}
  </section>;
}

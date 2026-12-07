import { useEffect, useRef, useState } from 'react';
import { formatVatBs, vatAmountCents, vatInvoiceDifferenceBs, vatDraftMatchesInvoice, type VatInvoiceChoice, type VatReceiptDraft } from './vatReceiptDraft.ts';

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

export function VatRetentionForm({companyId,onSaved,fixedInvoice,historyOnly=false}:{
  companyId:string;onSaved:()=>void;fixedInvoice?:VatInvoiceChoice;historyOnly?:boolean;
}) {
  const [choiceId,setChoiceId]=useState('');
  const [choiceMatch,setChoiceMatch]=useState<VatInvoiceChoice>();
  const [invoiceSearch,setInvoiceSearch]=useState('');
  const [lookup,setLookup]=useState({query:'',serial:0});
  const [remoteChoices,setRemoteChoices]=useState<VatInvoiceChoice[]>([]);
  const options=[...new Map([...remoteChoices,...(choiceMatch?[choiceMatch]:[])].map(item=>[item.id,item])).values()];
  const selected=fixedInvoice||options.find(item=>item.id===choiceId);
  const [mismatch,setMismatch]=useState(false);
  const [busy,setBusy]=useState(false);
  const [reading,setReading]=useState(false);
  const [draft,setDraft]=useState<VatReceiptDraft>({});
  const [sourceName,setSourceName]=useState('');
  const [originalPdf,setOriginalPdf]=useState<File|null>(null);
  const [suggested,setSuggested]=useState<VatReceiptDraft>({});
  const [reviewed,setReviewed]=useState(false);
  const [readingNote,setReadingNote]=useState('');
  const readSequence=useRef(0);
  const draftForm=useRef<HTMLFormElement>(null);
  const [comparison,setComparison]=useState<{key:string;invoice:VatInvoiceChoice}|null>(null);
  const exactInvoice=(draft.invoice||'').trim().toUpperCase();
  const exactRif=(draft.rif||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
  const compareKey=companyId+':'+exactInvoice+':'+exactRif;
  const comparisonInvoice=selected||(comparison?.key===compareKey?comparison.invoice:undefined);
  const storedTotalCents=vatAmountCents(comparisonInvoice?.totalBs);
  useEffect(()=>{
    if(selected||!/^[A-Z0-9][A-Z0-9./-]{0,58}$/.test(exactInvoice)||!/^[VEJGPC]\d{9}$/.test(exactRif)) return;
    const controller=new AbortController();
    const delay=setTimeout(()=>{
      fetch(root+'/invoices?'+new URLSearchParams({invoice:exactInvoice,rif:exactRif}),{
        signal:controller.signal,headers:{'X-Company-Id':companyId},cache:'no-store',
      }).then(async r=>{
        if(!r.ok||controller.signal.aborted) return;
        const result=await r.json();if(controller.signal.aborted) return;
        setComparison(result.data?.length===1?{key:compareKey,invoice:result.data[0]}:null);
      }).catch(()=>undefined);
    },250);
    return ()=>{clearTimeout(delay);controller.abort();};
  },[selected,exactInvoice,exactRif,compareKey,companyId]);
  const documentTotalCents=vatAmountCents(draft.invoiceTotalBs);
  const retainedCents=vatAmountCents(draft.amountBs);
  const difference=vatInvoiceDifferenceBs(comparisonInvoice?.totalBs,draft.invoiceTotalBs);
  const amountMismatch=difference!==null&&difference!==0;
  const hasDraft=reading||Boolean(sourceName||originalPdf||readingNote||Object.values(draft).some(Boolean));

  useEffect(()=>()=>{readSequence.current++;},[companyId]);
  const [error,setError]=useState('');
  const [receipt,setReceipt]=useState<Receipt|null>(null);
  const [files,setFiles]=useState<FiledReceipt[]>([]);
  const [filter,setFilter]=useState('');
  const [historyRequest,setHistoryRequest]=useState({invoice:fixedInvoice?.invoice||'',serial:0});
  useEffect(()=>{
    const controller=new AbortController();
    fetch(root+'?'+new URLSearchParams({invoice:historyRequest.invoice,saleId:fixedInvoice?.id||''}),
      {signal:controller.signal,headers:{'X-Company-Id':companyId},cache:'no-store'})
      .then(async r=>{
        if(!r.ok) throw new Error('No se pudo cargar el archivo privado de retenciones.');
        const result=await r.json();
        if(!controller.signal.aborted) setFiles(result.data||[]);
      }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[companyId,historyRequest,fixedInvoice?.id]);

  useEffect(()=>{
    if(fixedInvoice) return;
    const controller=new AbortController();
    fetch(root+'/invoices?q='+encodeURIComponent(lookup.query),{
      signal:controller.signal,headers:{'X-Company-Id':companyId},cache:'no-store',
    }).then(async r=>{
      if(!r.ok) throw new Error('No se pudieron buscar facturas registradas.');
      const result=await r.json();if(!controller.signal.aborted) setRemoteChoices(result.data||[]);
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[companyId,fixedInvoice?.id,lookup]);

  const readSource=async(file:File|null)=>{
    if(!file) return;
    const sequence=++readSequence.current;
    setError('');setReceipt(null);setDraft({});setSuggested({});setReviewed(false);
    setOriginalPdf(null);setSourceName(file.name);setReading(true);setReadingNote('');setMismatch(false);
    try {
      const reader=await import('./readVatReceipt.ts');
      if(sequence!==readSequence.current) return;
      if(reader.vatReceiptFileKind(file)==='pdf') setOriginalPdf(file);
      const {draft:values,multiple}=await reader.readVatReceipt(file);
      if(sequence!==readSequence.current) return;
      setDraft(values);setSuggested(values);
      setMismatch(Boolean(selected&&!vatDraftMatchesInvoice(values,selected)));
      setReadingNote(multiple?'El comprobante incluye varias facturas. Completa el número y los importes de una sola factura.':
        Object.keys(values).length?'Revisa lo que se rellenó y completa los campos vacíos.':
        'No se pudieron leer datos con seguridad. Puedes completarlos manualmente.');
    } catch(e) {
      if(sequence===readSequence.current) setReadingNote(e instanceof Error && /^(Elige un|La lectura automática admite)/.test(e.message)?e.message:
        'No se pudo leer el archivo automáticamente. Puedes llenar el formulario a mano.');
    } finally {if(sequence===readSequence.current) setReading(false);}
  };
  const clearDraft=()=>{
    ++readSequence.current;
    draftForm.current?.reset();
    setDraft({});setSuggested({});setOriginalPdf(null);setSourceName('');
    setReading(false);setReadingNote('');setReviewed(false);setMismatch(false);setError('');setComparison(null);
  };
  const submit=async(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(busy||reading||historyOnly||mismatch||amountMismatch||(Object.keys(suggested).length&&!reviewed)) return;
    const form=event.currentTarget;
    const data=new FormData(form);
    const file=originalPdf;
    setError('');setReceipt(null);
    if(documentTotalCents===null||retainedCents===null) {setError('Introduce el total y la retención en bolívares con hasta dos decimales.');return;}

    if (!(file instanceof File) || !file.name.toLowerCase().endsWith('.pdf') || file.size<=0 || file.size>5*1024*1024) {
      setError('Adjunta el PDF original de hasta 5 MB.');return;
    }
    setBusy(true);
    try{
      const pdf=await readPdf(file);
      const response=await fetch(root,{
        method:'POST',headers:{'Content-Type':'application/json','X-Company-Id':companyId},
        body:JSON.stringify({invoice:selected?.invoice||data.get('invoice'),rif:selected?.rif||data.get('rif'),certificate:data.get('certificate'),
          issuedOn:data.get('issuedOn'),amountBs:(retainedCents/100).toFixed(2),invoiceTotalBs:(documentTotalCents/100).toFixed(2),pdf}),
      });
      const result=await response.json();
      if(!response.ok) throw new Error(result.error||'No se pudo registrar la retención.');
      setReceipt(result);clearDraft();setFilter('');setHistoryRequest(old=>({invoice:fixedInvoice?.invoice||'',serial:old.serial+1}));onSaved();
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
    <h2 className="font-bold">{historyOnly?'Retenciones de IVA de la factura':'Registrar retención de IVA recibida'}</h2>
    {!historyOnly&&<p className="mt-1 text-sm text-slate-600">Usa los datos del comprobante. NEXOSS busca la factura por su número exacto y el RIF del cliente, guarda el PDF en privado y aplica la retención al saldo, sin sumar un cobro.</p>}
    {!historyOnly&&<form ref={draftForm} onSubmit={submit} className="mt-3 space-y-3">
      <fieldset disabled={busy||reading} className="space-y-3">
        {!fixedInvoice&&<div className="flex flex-wrap items-end gap-2">
          <label className="min-w-52 flex-1 text-sm font-semibold">Buscar factura registrada
            <input value={invoiceSearch} onChange={event=>setInvoiceSearch(event.currentTarget.value)}
              placeholder="Número, RIF o cliente" className={input} maxLength={80}
              onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();setLookup(old=>({query:invoiceSearch,serial:old.serial+1}));}}} />
          </label>
          <button type="button" className="rounded border px-3 py-2 text-sm" onClick={()=>setLookup(old=>({query:invoiceSearch,serial:old.serial+1}))}>Buscar factura</button>
        </div>}
        {fixedInvoice?<p className="text-sm text-slate-700">Factura seleccionada: <strong>{fixedInvoice.invoice}</strong> · {fixedInvoice.rif}</p>:
          options.length>0&&<label className="block text-sm font-semibold">Elegir factura registrada
            <select className={input} value={choiceId} onChange={event=>{
              const id=event.target.value;const choice=options.find(item=>item.id===id);
              setChoiceMatch(choice);setChoiceId(id);setMismatch(Boolean(choice&&!vatDraftMatchesInvoice(suggested,choice)));setReviewed(false);
            }}>
              <option value="">Escribir el número y RIF manualmente</option>
              {options.map(choice=><option key={choice.id} value={choice.id}>{choice.invoice} · {choice.label}</option>)}
            </select>
          </label>}
        {comparisonInvoice&&<div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
          <div className="grid gap-2 sm:grid-cols-2">
            <p>Total de la factura en NEXOSS: <strong>{storedTotalCents===null?'No disponible en Bs':formatVatBs(storedTotalCents)}</strong></p>
            <p>Total según el comprobante: <strong>{documentTotalCents===null?'Pendiente':formatVatBs(documentTotalCents)}</strong></p>
          </div>
          {difference===0&&<p className="mt-1 text-xs text-emerald-800">Los totales en bolívares coinciden.</p>}
        </div>}
        <label className="block rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm font-semibold">Leer comprobante (PDF o foto)
          <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" className={input}
            onChange={event=>void readSource(event.currentTarget.files?.[0]||null)} />
          <span className="mt-1 block font-normal text-slate-600">Hasta 5 MB. Se lee en este dispositivo y no modifica el saldo.</span>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          {([
            ['invoice','Número de factura',59],['rif','RIF del cliente',22],
            ['certificate','Número del comprobante',80],['issuedOn','Fecha del comprobante',10],
            ['invoiceTotalBs','Total de la factura en Bs según el comprobante',16],['amountBs','Monto retenido en Bs para esta factura',16],
          ] as const).map(([field,label,length])=><label key={field} className="text-sm font-semibold">
            {label}{suggested[field]&&<span className="ml-1 font-normal text-indigo-700">(sugerido)</span>}
            <input name={field} required maxLength={length} type={field==='issuedOn'?'date':'text'}
              inputMode={field==='amountBs'||field==='invoiceTotalBs'?'decimal':undefined}
              readOnly={Boolean(selected&&(field==='invoice'||field==='rif'))}
              value={field==='invoice'&&selected?selected.invoice:field==='rif'&&selected?selected.rif:draft[field]||''} className={input}
              onChange={event=>{const value=event.currentTarget.value;setDraft(previous=>({...previous,[field]:value}));setReviewed(false);}} />
          </label>)}
          <div className="text-sm sm:col-span-2">
            {originalPdf?<p>PDF original adjunto: <strong>{originalPdf.name}</strong></p>:
              <label className="font-semibold">PDF original para aplicar al saldo
                <input type="file" accept=".pdf,application/pdf" className={input} onChange={event=>{
                  const file=event.currentTarget.files?.[0];setError('');setReviewed(false);
                  if(file && (!/\.pdf$/i.test(file.name)||file.size<=0||file.size>5*1024*1024)){
                    setError('Adjunta el PDF original de hasta 5 MB.');setOriginalPdf(null);
                  }else setOriginalPdf(file||null);
                }} />
                {sourceName&&<span className="mt-1 block font-normal text-slate-600">La foto sirve para leer los datos. Adjunta el PDF original para guardar la retención.</span>}
              </label>}
          </div>
        </div>
        {Object.keys(suggested).length>0&&<label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={reviewed} onChange={event=>setReviewed(event.target.checked)} />
          Confirmo que los datos coinciden con el PDF original.
        </label>}
      </fieldset>
      {(reading||readingNote)&&<p role="status" className="text-sm text-slate-700">{reading?'Leyendo comprobante…':readingNote}</p>}
      {mismatch&&<p role="alert" className="text-sm text-rose-700">El comprobante leído no coincide con la factura o el RIF seleccionados. Elige el archivo correcto o cambia la factura.</p>}
      {amountMismatch&&<p role="alert" className="text-sm text-rose-700">Los totales difieren por {formatVatBs(Math.abs(difference!))}. Revisa la factura y el comprobante antes de aplicar.</p>}
      <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={busy||reading||mismatch||amountMismatch||!originalPdf||(Object.keys(suggested).length>0&&!reviewed)} className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
        {busy?'Verificando…':'Vincular y aplicar al saldo'}
      </button>
      {hasDraft&&<button type="button" disabled={busy} onClick={clearDraft} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-800 disabled:opacity-50">Limpiar borrador</button>}
      </div>
    </form>}
    {error&&<p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
    {receipt&&<div className="mt-2 text-sm text-emerald-800" role="status">
      <p>{receipt.duplicate?'La retención ya estaba registrada. No se aplicó de nuevo.':'Retención vinculada.'} Factura {receipt.invoice}. Saldo: US$ {Number(receipt.remaining).toFixed(2)}.</p>
      <button type="button" onClick={()=>void download(receipt.id)} className="underline">Descargar comprobante privado</button>
    </div>}
    {!fixedInvoice&&<form className="mt-4 flex flex-wrap items-end gap-2 border-t pt-3" onSubmit={event=>{
      event.preventDefault();setHistoryRequest(old=>({invoice:filter,serial:old.serial+1}));
    }}>
      <label className="text-sm font-semibold">Comprobantes guardados
        <input value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Buscar por número de factura" className={input} />
      </label>
      <button type="submit" className="rounded border px-3 py-2 text-sm">Buscar</button>
    </form>}
    {fixedInvoice&&files.length===0&&<p className="mt-2 text-sm text-slate-600">No hay comprobantes guardados para mostrar.</p>}
    {files.map(file=><p key={file.id} className="mt-2 text-sm">
      {file.invoice} · {file.certificate} · Bs {Number(file.amountBs).toFixed(2)}{' '}
      <button type="button" className="text-indigo-700 underline" onClick={()=>void download(file.id)}>PDF privado</button>
    </p>)}
  </section>;
}

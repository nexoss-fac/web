import React,{useEffect,useRef,useState} from 'react';
import {defaultInvoicePrintLayout,invoicePaper,parseInvoicePrintLayout,type InvoicePrintSettings,type PaperKey,type InvoicePrintLayout} from '../../domain/invoicePrintLayout';

const endpoint='/api/company/invoice-layout';
const input='rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';

export function CompanyInvoicePrintSettings({companyId}:{companyId:string}){
 const [settings,setSettings]=useState<InvoicePrintSettings|null>(null);
 const [layout,setLayout]=useState(defaultInvoicePrintLayout);
 const [paper,setPaper]=useState<PaperKey>('letter');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const scope=useRef<AbortController|null>(null);
 useEffect(()=>{
  const ctl=new AbortController();scope.current=ctl;
  void fetch(endpoint,{headers:{'X-Company-Id':companyId},cache:'no-store',signal:ctl.signal})
   .then(async r=>{const data=await r.json();if(!r.ok||data.companyId!==companyId)throw new Error(data.error||'No se pudo cargar el formato.');return data as InvoicePrintSettings;})
   .then(data=>{if(!ctl.signal.aborted){setSettings(data);setLayout(data.layout);setPaper(data.layout.selected==='current'?'letter':data.layout.selected);}})
   .catch(e=>{if(!ctl.signal.aborted)setError(e.message);});
  return()=>ctl.abort();
 },[companyId]);
 const save=async(e:React.FormEvent)=>{
  e.preventDefault();const signal=scope.current?.signal;
  if(!settings||!signal||signal.aborted||busy)return;
  const data=parseInvoicePrintLayout(layout);
  setError('');setNotice('');
  if(!data){setError('Usa márgenes enteros de 5 a 30 mm.');return;}
  setBusy(true);
  try{
   const r=await fetch(endpoint,{method:'PUT',headers:{'X-Company-Id':companyId,'Content-Type':'application/json'},signal,body:JSON.stringify(data)});
   const result=await r.json();if(!r.ok||result.companyId!==companyId)throw new Error(result.error||'No se pudo guardar.');
   if(!signal.aborted){setLayout(result.layout);setNotice('Formato guardado para esta empresa.');window.dispatchEvent(new Event('nexoss:invoice-layout-updated'));}
  }catch(e){if(!signal.aborted)setError((e as Error).message);}
  finally{if(!signal.aborted)setBusy(false);}
 };
 const choose=(value:InvoicePrintLayout['selected'])=>{setLayout(old=>({...old,selected:value}));if(value!=='current')setPaper(value);};
 const margin=(side:'top'|'bottom',value:string)=>setLayout(old=>({...old,margins:{...old.margins,[paper]:{...old.margins[paper],[side]:value===''?0:Number(value)}}}));
 return <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
  <h3 className="text-lg font-bold text-slate-900">Formato de impresión de factura</h3>
  <p className="text-sm text-slate-600">Elige el formato predeterminado de esta empresa. El ticket y el papel preimpreso siguen en sus opciones actuales.</p>
  {error&&<p role="alert" className="text-sm text-rose-800">{error}</p>}
  {notice&&<p role="status" className="text-sm text-teal-800">{notice}</p>}
  {!settings&&!error&&<p role="status">Cargando formato…</p>}
  {settings&&<form className="space-y-3" onSubmit={save}>
   <label className="grid gap-1 text-sm sm:max-w-md">Formato predeterminado
    <select className={input} value={layout.selected} onChange={e=>choose(e.target.value as InvoicePrintLayout['selected'])} disabled={busy}>
     <option value="current">Conservar la vista actual</option><option value="letter">Carta vertical</option><option value="halfLetter">Media carta horizontal</option>
    </select>
   </label>
   <fieldset className="flex flex-wrap items-end gap-3 rounded-lg border p-3" disabled={busy}>
    <legend className="px-1 text-sm font-semibold">Márgenes por formato</legend>
    <label className="grid gap-1 text-sm">Formato a ajustar<select className={input} value={paper} onChange={e=>setPaper(e.target.value as PaperKey)}>
     <option value="letter">{invoicePaper.letter.label}</option><option value="halfLetter">{invoicePaper.halfLetter.label}</option>
    </select></label>
    <label className="grid gap-1 text-sm">Superior (mm)<input required type="number" min={5} max={30} className={input} value={layout.margins[paper].top||''} onChange={e=>margin('top',e.target.value)}/></label>
    <label className="grid gap-1 text-sm">Inferior (mm)<input required type="number" min={5} max={30} className={input} value={layout.margins[paper].bottom||''} onChange={e=>margin('bottom',e.target.value)}/></label>
   </fieldset>
   <div className="rounded-lg border bg-slate-50 p-3 text-sm" aria-label="Vista previa del encabezado">
    {settings.brand.logoUrl&&<img src={settings.brand.logoUrl} alt="Logo de la empresa" referrerPolicy="no-referrer" className="mb-2 h-12 max-w-full object-contain"/>}
    <p className="font-semibold">{settings.brand.legalName||settings.brand.tradeName||'Configura el nombre en Información empresarial'}</p>
    {settings.brand.taxId&&<p>RIF: {settings.brand.taxId}</p>}{settings.brand.address&&<p>{settings.brand.address}</p>}
   </div>
   <button disabled={busy} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Guardar formato</button>
  </form>}
 </section>;
}

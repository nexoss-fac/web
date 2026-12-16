import { invoicePageCss, parseInvoicePrintLayout, type InvoicePrintBrand } from '../../domain/invoicePrintLayout';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { InvoiceDocument } from '../common/InvoiceDocument';
import { ProfessionalFees } from './ProfessionalFees';
import React, { useEffect, useRef, useState } from 'react';
import { CreditCard,CreditFilters,type CreditStatus } from '../credit/CreditListParts';
import { CLINIC_BILLING, clinicChargeLines, clinicCurrencies, clinicMoney, clinicPaymentMethods, type ClinicCurrency } from '../../domain/clinicBilling';
import { useCompanyDocumentIdentity } from '../../hooks/useCompanyDocumentIdentity';

type Tariff = { service:string; currency:ClinicCurrency; unitCents:number };
type Draft = {service:string; quantity:number; unitPrice:string};
type Settings = {prefix:string; next_number:number; issued_count:number; tariffs:Tariff[]};
type Receipt = {id:string; amount_cents:number; method:string; created_at:string};
type Charge = {id:string; lines:{service:string; quantity:number; unitCents:number; totalCents:number}[]; currency:ClinicCurrency;
 total_cents:number; paid_cents:number; patient_name:string; patient_document?:string; bill_number?:string; billed_at?:string; fiscal_reference?:string};
const control='rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const primary='rounded-lg bg-[#102b4c] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50';
const secondary='rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50';
const empty = ():Draft => ({service:'',quantity:1,unitPrice:''});
const emptySettings: Settings = {prefix:'CL',next_number:1,issued_count:0,tariffs:[]};

async function billingRequest<T>(companyId:string, resource:string, init:RequestInit={}):Promise<T> {
 const res=await fetch(CLINIC_BILLING+resource,{...init,cache:'no-store',headers:{'x-company-id':companyId,'Content-Type':'application/json'}});
 const data=await res.json().catch(()=>null);
 if(!res.ok || !data) throw new Error(data?.error || 'No se pudo completar la operación.');
 return data as T;
}

export function ClinicQuoteEditor({companyId,patient,services}:{companyId:string;patient:{id:string;name:string};services:string[]}) {
 const [expanded,setExpanded]=useState(false);
 const [tariffs,setTariffs]=useState<Tariff[]>([]);
 const [currency,setCurrency]=useState<ClinicCurrency>('USD');
 const [rows,setRows]=useState<Draft[]>([empty()]);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const request=useRef<{id:string;signature:string}|null>(null);
 const guard=useRef<AbortController|null>(null);
 useEffect(()=>{const c=new AbortController();guard.current=c;return()=>c.abort();},[]);
 useEffect(()=>{
  if(!expanded) return;
  const c=new AbortController();
  void billingRequest<{settings:Settings}>(companyId,'/settings',{signal:c.signal})
   .then(r=>{if(!c.signal.aborted)setTariffs(r.settings.tariffs);}).catch(()=>{if(!c.signal.aborted)setError('No se cargaron las tarifas base. Puedes colocar el precio manualmente.');});
  return()=>c.abort();
 },[companyId,expanded]);
 const names=[...new Set([...services,...tariffs.filter(t=>t.currency===currency).map(t=>t.service)])];
 const update=(idx:number,patch:Partial<Draft>)=>setRows(current=>current.map((r,i)=>i===idx?{...r,...patch}:r));
 const preview=clinicChargeLines(rows);
 const save=async(e:React.FormEvent)=>{
  e.preventDefault(); const signal=guard.current?.signal;
  if(busy||!signal||signal.aborted||!preview)return;
  const signature=JSON.stringify([currency,rows]);
  const requestId=request.current?.signature===signature?request.current.id:crypto.randomUUID();
  request.current={signature,id:requestId}; setBusy(true);setError('');setNotice('');
  try{
   await billingRequest(companyId,'/patients/'+encodeURIComponent(patient.id)+'/quotes',{method:'POST',body:JSON.stringify({requestId,currency,lines:rows}),signal});
   if(signal.aborted)return;
   request.current=null;setRows([empty()]);setExpanded(false);setNotice('Presupuesto enviado a Facturación → Pendientes. Aún no se ha cobrado.');
  }catch(e){if(!signal.aborted)setError((e as Error).message);}
  finally{if(!signal.aborted)setBusy(false);}
 };
 return <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <div><h3 className="font-semibold">Presupuesto del paciente</h3><p className="text-sm text-slate-600">Coloca el precio por tratamiento y envíalo a recepción sin cobrar.</p></div>
   <button className={secondary} type="button" disabled={busy} aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'Cerrar presupuesto':'Preparar presupuesto'}</button>
  </div>
  {notice&&<p role="status" className="text-sm text-teal-800">{notice}</p>}
  {error&&<p role="alert" className="text-sm text-rose-700">{error}</p>}
  {expanded&&<form onSubmit={save} className="space-y-3">
   <p className="text-sm"><strong>Paciente:</strong> {patient.name}</p>
   <p className="text-xs text-slate-600">Escribe solo conceptos para facturar. No incluyas diagnósticos ni notas clínicas.</p>
   <label className="grid w-fit gap-1 text-sm">Moneda <select className={control} disabled={busy} value={currency} onChange={e=>{setCurrency(e.target.value as ClinicCurrency);setRows(old=>old.map(line=>({...line,unitPrice:''})));}}>
    {clinicCurrencies.map(c=><option key={c}>{c}</option>)}</select></label>
   {rows.map((row,i)=><fieldset className="grid items-end gap-2 rounded-lg border border-slate-200 p-2 sm:grid-cols-2" key={i} disabled={busy}>
    <legend className="px-1 text-xs">Tratamiento {i+1}</legend>
    {names.length>0&&<label className="grid gap-1 text-sm sm:col-span-2">Elegir del catálogo <select value="" className={control} onChange={e=>{
     if(!e.target.value)return;
     const tariff=tariffs.find(t=>t.service===e.target.value&&t.currency===currency);
     update(i,{service:e.target.value,unitPrice:tariff?(tariff.unitCents/100).toFixed(2):''});
    }}><option value="">Selecciona o escribe uno abajo</option>{names.map(n=><option key={n}>{n}</option>)}</select></label>}
    <label className="grid gap-1 text-sm sm:col-span-2">Concepto <input maxLength={120} required value={row.service} className={control} onChange={e=>update(i,{service:e.target.value})}/></label>
    <label className="grid gap-1 text-sm">Cantidad <input type="number" min={1} max={99} required value={row.quantity} className={control} onChange={e=>update(i,{quantity:Number(e.target.value)})}/></label>
    <label className="grid gap-1 text-sm">Precio unitario ({currency}) <input inputMode="decimal" maxLength={11} required value={row.unitPrice} className={control} onChange={e=>update(i,{unitPrice:e.target.value})}/></label>
    {rows.length>1&&<button className={secondary} type="button" onClick={()=>setRows(old=>old.filter((_,n)=>n!==i))}>Quitar tratamiento</button>}
   </fieldset>)}
   <div className="flex flex-wrap items-center gap-2"><button className={secondary} type="button" disabled={busy||rows.length>=20} onClick={()=>setRows(old=>[...old,empty()])}>Añadir tratamiento</button>
   <button className={primary} disabled={busy||!preview}>{busy?'Guardando…':'Enviar a recepción'}</button>
   {preview&&<strong>Total: {clinicMoney(preview.total,currency)}</strong>}</div>
  </form>}
 </section>;
}

export function ClinicBilling({companyId,canConfigure}:{companyId:string;canConfigure:boolean}) {
 const [view,setView]=useState<'pending'|'issued'|'settings'|'professionalFees'>('pending');
 const [query,setQuery]=useState('');const [creditStatus,setCreditStatus]=useState<CreditStatus>('all');
 const [rows,setRows]=useState<Charge[]>([]);
 const [page,setPage]=useState(0);const [next,setNext]=useState<number|null>(null);
 const [settings,setSettings]=useState<Settings>(emptySettings);
 const [tariffs,setTariffs]=useState<{service:string;currency:ClinicCurrency;price:string}[]>([]);
 const [open,setOpen]=useState('');
 const [amount,setAmount]=useState('');const [method,setMethod]=useState<typeof clinicPaymentMethods[number]>('Efectivo');
 const [fiscal,setFiscal]=useState('');
 const [professional,setProfessional]=useState('');
 const [professionals,setProfessionals]=useState<{id:string;name:string}[]>([]);
 const [feeOptionsError,setFeeOptionsError]=useState('');
 const [feeOptionsReady,setFeeOptionsReady]=useState(false);
 const [receipts,setReceipts]=useState<Receipt[]>([]);
 const [loading,setLoading]=useState(false);const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');const [notice,setNotice]=useState('');
 const [refresh,update]=useState(0);
 const request=useRef<{id:string;signature:string}|null>(null);
 const scope=useRef<AbortController|null>(null);
 const brand=useCompanyDocumentIdentity();
 useEffect(()=>{const c=new AbortController();scope.current=c;return()=>c.abort();},[]);
 useEffect(()=>{
  const c=new AbortController();setLoading(true);setError('');setOpen('');
  if(view==='professionalFees'){setLoading(false);return ()=>c.abort();}
  if(view==='settings'){
   void billingRequest<{settings:Settings}>(companyId,'/settings',{signal:c.signal}).then(({settings:s})=>{
    if(!c.signal.aborted){setSettings(s);setTariffs(s.tariffs.map(t=>({...t,price:(t.unitCents/100).toFixed(2)})));}
   }).catch(e=>{if(!c.signal.aborted)setError(e.message);}).finally(()=>{if(!c.signal.aborted)setLoading(false);});
  }else{
   setRows([]);
   void billingRequest<{charges:Charge[];nextOffset:number|null}>(companyId,'/queue?'+new URLSearchParams({state:view,offset:String(page),...(view==='issued'?{q:query,balance:creditStatus}:{})}),{signal:c.signal})
   .then(r=>{if(!c.signal.aborted){setRows(r.charges);setNext(r.nextOffset);}})
   .catch(e=>{if(!c.signal.aborted)setError(e.message);}).finally(()=>{if(!c.signal.aborted)setLoading(false);});
  }
  return()=>c.abort();
 },[companyId,view,page,refresh,query,creditStatus]);
 useEffect(()=>{
  if(view!=='issued'||!open)return;
  const c=new AbortController();setReceipts([]);
  void billingRequest<{receipts:Receipt[]}>(companyId,'/charges/'+open+'/receipts',{signal:c.signal})
  .then(r=>{if(!c.signal.aborted)setReceipts(r.receipts);}).catch(e=>{if(!c.signal.aborted)setError(e.message);});
  return()=>c.abort();
 },[companyId,open,view]);
 useEffect(()=>{
  if(view!=='pending'||!open)return;
  const c=new AbortController();setProfessional('');setProfessionals([]);setFeeOptionsError('');setFeeOptionsReady(false);
  void billingRequest<{professionals:{id:string;name:string}[]}>(companyId,'/fee-professional-options',{signal:c.signal})
   .then(r=>{if(!c.signal.aborted){setProfessionals(r.professionals);setFeeOptionsReady(true);}})
   .catch(e=>{if(!c.signal.aborted)setFeeOptionsError(e.message);});
  return ()=>c.abort();
 },[companyId,open,view,refresh]);
 const transact=async(endpoint:string,body:object,success:string,verb='POST')=>{
  const signal=scope.current?.signal;if(!signal||signal.aborted||busy)return;
  setBusy(true);setError('');setNotice('');
  try{await billingRequest(companyId,endpoint,{signal,method:verb,body:JSON.stringify(body)});
   if(signal.aborted)return;
   request.current=null;setAmount('');setFiscal('');setNotice(success);update(x=>x+1);
  }catch(e){if(!signal.aborted)setError((e as Error).message);}
  finally{if(!signal.aborted)setBusy(false);}
 };
 const print=async(c:Charge)=>{
  const signal=scope.current?.signal;
  if(!signal||signal.aborted)return;
  const w=window.open('about:blank','_blank','popup,width=800,height=650');
  if(!w){setError('Permite ventanas emergentes para imprimir.');return;}
  w.opener=null;setError('');
  try{
   w.document.body.textContent='Cargando el formato de la empresa…';
   const response=await fetch('/api/company/invoice-layout',{headers:{'X-Company-Id':companyId},cache:'no-store',signal});
   if(!response.ok)throw new Error('No se pudo verificar la plantilla de impresión de esta empresa.');
   const settings=await response.json();
   const layout=parseInvoicePrintLayout(settings?.layout);
   if(settings?.companyId!==companyId||!layout)throw new Error('No se pudo verificar la plantilla de impresión de esta empresa.');
   if(w.closed||signal.aborted){if(!w.closed)w.close();return;}
   const d=w.document;d.title='Cuenta de cobro interna';d.documentElement.lang='es';
   d.body.replaceChildren();
   const invoiceBrand:Partial<InvoicePrintBrand>=settings.brand&&typeof settings.brand==='object'?settings.brand:{};
   const fallbackName=brand.companyId===companyId&&brand.companyName?brand.companyName:'Clínica';
   const disclaimer='Documento de control interno. No sustituye una factura fiscal.';
   if(layout.selected==='current'){
    d.body.style.cssText='font:15px system-ui;max-width:720px;margin:35px auto;padding:0 20px;color:#142334';
    const add=(tag:string,text:string)=>{const el=d.createElement(tag);el.textContent=text;d.body.appendChild(el);};
    add('h1',fallbackName);
    add('h2','Cuenta de cobro interna '+c.bill_number);
    add('p',disclaimer);
    add('p','Paciente: '+c.patient_name+(c.patient_document?' · '+c.patient_document:''));
    if(c.fiscal_reference)add('p','Referencia fiscal externa: '+c.fiscal_reference);
    for(const line of c.lines)add('p',line.quantity+' × '+line.service+' · '+clinicMoney(line.totalCents,c.currency));
    add('p','Total: '+clinicMoney(c.total_cents,c.currency));
    add('p','Pagado: '+clinicMoney(c.paid_cents,c.currency));
    add('p','Saldo: '+clinicMoney(c.total_cents-c.paid_cents,c.currency));
   }else{
    const style=d.createElement('style');
    style.textContent=invoicePageCss(layout.selected,layout)+' body{margin:0} @media screen{body{margin:20px}}';
    d.head.append(style);
    const preprinted=layout.margins[layout.selected].hideCompanyHeader===true;
    const container=d.createElement('main');
    d.body.appendChild(container);
    const root=createRoot(container);
    flushSync(()=>root.render(<InvoiceDocument brand={{...invoiceBrand,legalName:invoiceBrand.legalName||invoiceBrand.tradeName||fallbackName}}
     preprinted={preprinted} title="Cuenta de cobro interna" number={c.bill_number||'—'}
     date={c.billed_at?new Date(c.billed_at).toLocaleDateString('es-VE',{timeZone:'America/Caracas'}):undefined}
     fields={[{label:'Paciente',value:c.patient_name,detail:c.patient_document},{label:'Moneda',value:c.currency}]}
     lines={c.lines.map(line=>({quantity:String(line.quantity),description:line.service,unit:clinicMoney(line.unitCents,c.currency),total:clinicMoney(line.totalCents,c.currency)}))}
     unitLabel="P. unitario" totalLabel="Importe"
     observations={c.fiscal_reference?['Referencia fiscal externa: '+c.fiscal_reference]:['Cuenta interna de recepción']}
     totals={[
      {label:'Total',value:clinicMoney(c.total_cents,c.currency)},
      {label:'Pagado',value:clinicMoney(c.paid_cents,c.currency)},
      {label:'Saldo',value:clinicMoney(c.total_cents-c.paid_cents,c.currency),primary:true},
     ]} disclaimer={disclaimer}/>));
    w.addEventListener('pagehide',()=>root.unmount(),{once:true});
   }
   await Promise.race([Promise.all(Array.from(d.images).map(image=>image.decode().catch(()=>undefined))),new Promise(resolve=>window.setTimeout(resolve,2000))]);
   if(signal.aborted){if(!w.closed)w.close();return;}
   if(!w.closed){w.focus();w.print();}
  }catch(e){
   if(!w.closed)w.close();
   if(!signal.aborted)setError(e instanceof Error?e.message:'No se pudo imprimir la cuenta.');
  }
 };
 return <div className="mx-auto max-w-5xl space-y-4 p-3 sm:p-6">
  <header><h1 className="text-2xl font-semibold">Facturación clínica</h1><p className="text-sm text-slate-600">Presupuestos, cuentas de cobro internas y abonos. La factura fiscal se emite por el medio autorizado de la clínica.</p></header>
  <nav aria-label="Facturación clínica" className="flex flex-wrap gap-2">{(['pending','issued',...(canConfigure?['settings','professionalFees']:[])] as typeof view[]).map(v=><button key={v} disabled={busy} aria-pressed={view===v} className={view===v?primary:secondary} onClick={()=>{setPage(0);setNotice('');setView(v);}}>{v==='pending'?'Pendientes':v==='issued'?'Emitidas y abonos':v==='professionalFees'?'Honorarios':'Tarifas y numeración'}</button>)}</nav>
  {view==='issued'&&<CreditFilters entity="Cuenta o paciente" query={query} status={creditStatus} allowAll disabled={busy}
   onQuery={value=>{setQuery(value);setPage(0);}} onStatus={value=>{setCreditStatus(value);setPage(0);}}/>}
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
  {notice&&<p role="status" className="rounded-lg bg-teal-50 p-3 text-sm text-teal-900">{notice}</p>}
  {view==='professionalFees'&&canConfigure?<ProfessionalFees companyId={companyId} request={billingRequest}/>:loading?<p role="status" className="text-sm">Cargando…</p>:view==='settings'&&canConfigure?<form className="space-y-3 rounded-xl border border-slate-200 bg-white p-4" onSubmit={e=>{e.preventDefault();void transact('/settings',{prefix:settings.prefix,nextNumber:settings.next_number,tariffs},'Configuración guardada.','PUT');}}>
   <p className="text-sm">La numeración interna se fija antes de emitir la primera cuenta. Cambiar una tarifa no modifica presupuestos guardados.</p>
   <div className="flex flex-wrap gap-3">
    <label className="grid gap-1 text-sm">Prefijo interno <input maxLength={12} required className={control} disabled={busy||settings.issued_count>0} value={settings.prefix} onChange={e=>setSettings({...settings,prefix:e.target.value.toUpperCase()})}/></label>
    <label className="grid gap-1 text-sm">Siguiente número interno <input type="number" min={1} max={999999999} required className={control} disabled={busy||settings.issued_count>0} value={settings.next_number} onChange={e=>setSettings({...settings,next_number:Number(e.target.value)})}/></label>
   </div>
   {tariffs.map((t,i)=><fieldset disabled={busy} key={i} className="grid gap-2 rounded-lg border p-2 sm:grid-cols-4">
    <label className="grid gap-1 text-sm">Servicio <input required maxLength={120} className={control} value={t.service} onChange={e=>setTariffs(old=>old.map((r,j)=>j===i?{...r,service:e.target.value}:r))}/></label>
    <label className="grid gap-1 text-sm">Moneda <select className={control} value={t.currency} onChange={e=>setTariffs(old=>old.map((r,j)=>j===i?{...r,currency:e.target.value as ClinicCurrency}:r))}>{clinicCurrencies.map(c=><option key={c}>{c}</option>)}</select></label>
    <label className="grid gap-1 text-sm">Tarifa base <input required inputMode="decimal" maxLength={11} className={control} value={t.price} onChange={e=>setTariffs(old=>old.map((r,j)=>j===i?{...r,price:e.target.value}:r))}/></label>
    <button type="button" className={secondary} onClick={()=>setTariffs(old=>old.filter((_,j)=>i!==j))}>Quitar</button>
   </fieldset>)}
   <button type="button" className={secondary} disabled={busy||tariffs.length>=80} onClick={()=>setTariffs(old=>[...old,{service:'',currency:'USD',price:''}])}>Añadir tarifa</button>{' '}
   <button className={primary} disabled={busy}>Guardar configuración</button>
  </form>:<>
   {!rows.length&&<p className="text-sm text-slate-600">{view==='pending'?'No hay presupuestos pendientes.':'No hay cuentas emitidas que coincidan con el filtro.'}</p>}
   {rows.map(c=><CreditCard key={c.id}
    heading={c.bill_number?`${c.bill_number} · ${c.patient_name}`:c.patient_name}
    description={[c.patient_document||'Sin documento en ficha',c.fiscal_reference?'Ref. externa '+c.fiscal_reference:''].filter(Boolean).join(' · ')}
    total={clinicMoney(c.total_cents,c.currency)} paid={c.bill_number?clinicMoney(c.paid_cents,c.currency):undefined}
    balance={c.bill_number?clinicMoney(c.total_cents-c.paid_cents,c.currency):undefined}
    actions={<><button disabled={busy} className={secondary} aria-expanded={open===c.id} onClick={()=>{setOpen(open===c.id?'':c.id);setProfessional('');setFeeOptionsReady(false);setFiscal('');setAmount('');}}>{view==='pending'?'Revisar y emitir':'Abonos y detalle'}</button>
     {c.bill_number&&<button className={secondary} onClick={()=>void print(c)}>Imprimir cuenta</button>}</>}>
    <ul className="text-sm text-slate-700">{c.lines.map((line,i)=><li key={i}>{line.quantity} × {line.service} · {clinicMoney(line.totalCents,c.currency)}</li>)}</ul>
    {open===c.id&&view==='pending'&&<form className="space-y-2 border-t pt-2" onSubmit={e=>{e.preventDefault();void transact('/charges/'+c.id+'/issue',{fiscalReference:fiscal,professionalId:professional},'Cuenta emitida. Aparece en Emitidas y abonos.');}}>
     <label className="grid gap-1 text-sm">Número fiscal externo (opcional)<input maxLength={65} value={fiscal} disabled={busy} className={control} onChange={e=>setFiscal(e.target.value)}/></label>
     {feeOptionsError&&<p role="alert" className="text-sm text-rose-800">No se pudo consultar Profesionales. Cierra y vuelve a abrir el presupuesto.</p>}
     {professionals.length>0&&<label className="grid gap-1 text-sm">Profesional para honorarios
      <select className={control} value={professional} disabled={busy} onChange={e=>setProfessional(e.target.value)}>
       <option value="">Sin honorarios en esta cuenta</option>
       {professionals.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
     </label>}
     <button className={primary} disabled={busy||!feeOptionsReady}>Confirmar cuenta de cobro interna</button>
    </form>}
    {open===c.id&&view==='issued'&&<>
     <ul className="text-sm">{receipts.map(r=><li key={r.id}>{clinicMoney(r.amount_cents,c.currency)} · {r.method} · {new Date(r.created_at).toLocaleDateString('es-VE')}</li>)}</ul>
     {c.paid_cents<c.total_cents&&<form className="flex flex-wrap items-end gap-2 border-t pt-2" onSubmit={e=>{e.preventDefault();
      const signature=JSON.stringify([c.id,amount,method]);const requestId=request.current?.signature===signature?request.current.id:crypto.randomUUID();
      request.current={id:requestId,signature};void transact('/charges/'+c.id+'/receipts',{amount,method,requestId},'Pago registrado.');
     }}>
      <label className="grid gap-1 text-sm">Monto ({c.currency}) <input required maxLength={11} inputMode="decimal" value={amount} disabled={busy} className={control} onChange={e=>setAmount(e.target.value)}/></label>
      <label className="grid gap-1 text-sm">Método <select value={method} disabled={busy} className={control} onChange={e=>setMethod(e.target.value as typeof method)}>{clinicPaymentMethods.map(m=><option key={m}>{m}</option>)}</select></label>
      <button type="button" className={secondary} disabled={busy} onClick={()=>setAmount(((c.total_cents-c.paid_cents)/100).toFixed(2))}>Usar saldo completo</button>
      <button className={primary} disabled={busy}>Registrar pago</button>
     </form>}
    </>}
   </CreditCard>)}
   <div className="flex gap-2">{page>0&&<button disabled={busy} className={secondary} onClick={()=>setPage(Math.max(0,page-30))}>Anterior</button>}{next!==null&&<button disabled={busy} className={secondary} onClick={()=>setPage(next)}>Siguiente</button>}</div>
  </>}
 </div>;
}

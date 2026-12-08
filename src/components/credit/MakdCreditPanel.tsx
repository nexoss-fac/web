import React, { useEffect, useRef, useState } from 'react';

type Money = number | string;
type Credit = { id:string; invoice:string; customer:string; issued:string|null; total:Money; paid:Money; balance:Money };
type Payment = { amount_usd:Money; amount_bs:Money; exchange_rate:Money; method:string; reference:string; paid_at:string };
type Draft = {requestId:string;currency:'USD'|'Bs';amount:string;rate:string;method:string;reference:string};
const usd=(value:Money)=>new Intl.NumberFormat('es-VE',{style:'currency',currency:'USD'}).format(Number(value));
const bs=(value:Money)=>`Bs ${Number(value).toLocaleString('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const date=(value:string|null)=>value ? new Intl.DateTimeFormat('es-VE',{dateStyle:'short',timeZone:'America/Caracas'}).format(new Date(value)) : 'Sin fecha';
const methodOptions=['Efectivo','Transferencia','Pago móvil','Punto de venta','Zelle','Otro'];
const input='w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const button='rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50';
const primary='rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50';
const endpoint='/api/sales/credits';

async function request<T>(companyId:string,path='',body?:Draft,signal?:AbortSignal):Promise<T>{
  const response=await fetch(endpoint+path,{method:body?'POST':'GET',signal,cache:'no-store',
    headers:{'x-company-id':companyId,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||'No se pudo consultar Crédito.');
  return data as T;
}

export function MakdCreditPanel({companyId}:{companyId:string}){
  const [query,setQuery]=useState('');
  const [status,setStatus]=useState<'open'|'paid'>('open');
  const [page,setPage]=useState(0);
  const [revision,setRevision]=useState(0);
  const [rows,setRows]=useState<Credit[]>([]);
  const [more,setMore]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [credit,setCredit]=useState<Credit|null>(null);
  const [draft,setDraft]=useState<Draft|null>(null);
  const [history,setHistory]=useState<Payment[]|null>(null);
  const [historyError,setHistoryError]=useState('');
  const [paymentError,setPaymentError]=useState('');
  const [busy,setBusy]=useState(false);
  const submitLock=useRef(false);
  const writeSignal=useRef<AbortController|null>(null);
  const [uncertain,setUncertain]=useState(false);
  useEffect(()=>()=>writeSignal.current?.abort(),[]);

  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true);setError('');setRows([]);setMore(false);
    const timeout=setTimeout(()=>{
      void request<{rows:Credit[];more:boolean}>(companyId,`?${new URLSearchParams({q:query,status,page:String(page)})}`,undefined,controller.signal)
        .then(data=>{if(!controller.signal.aborted){setRows(data.rows);setMore(data.more);}})
        .catch(err=>{if(!controller.signal.aborted)setError(String(err.message));})
        .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    },180);
    return ()=>{clearTimeout(timeout);controller.abort();};
  },[companyId,query,status,page,revision]);

  useEffect(()=>{
    if(!credit?.id)return;
    const controller=new AbortController();
    setHistory(null);setHistoryError('');
    void request<{rows:Payment[]}>(companyId,`/${encodeURIComponent(credit.id)}/payments`,undefined,controller.signal)
      .then(data=>{if(!controller.signal.aborted)setHistory(data.rows);})
      .catch(err=>{if(!controller.signal.aborted)setHistoryError(String(err.message));});
    return ()=>controller.abort();
  },[companyId,credit?.id,revision]);

  function select(row:Credit,pay:boolean){
    setCredit(row);setHistory(null);setHistoryError('');setPaymentError('');setNotice('');setUncertain(false);
    setDraft(pay?{requestId:crypto.randomUUID(),currency:'USD',amount:'',rate:'',method:'Efectivo',reference:''}:null);
  }
  function change<K extends keyof Draft>(key:K,value:Draft[K]){
    setDraft(d=>d?{...d,[key]:value}:null);
  }
  async function submit(event:React.FormEvent){
    event.preventDefault();
    if(!draft||!credit||submitLock.current)return;
    submitLock.current=true;setBusy(true);setPaymentError('');
    const controller=new AbortController();
    writeSignal.current=controller;
    try{
      const data=await request<{remaining:Money;duplicate:boolean}>(companyId,`/${encodeURIComponent(credit.id)}/payments`,draft,controller.signal);
      if(controller.signal.aborted)return;
      setNotice(`${credit.invoice}: ${Number(data.remaining)===0?'factura pagada':`saldo pendiente ${usd(data.remaining)}`}.${data.duplicate?' El abono ya se había registrado.':''}`);
      setCredit(null);setDraft(null);setUncertain(false);setPage(0);setRevision(n=>n+1);
    }catch(err){
      if(!controller.signal.aborted){
        setPaymentError(err instanceof Error?err.message:'No se confirmó el abono.');
        if(err instanceof TypeError || /No se pudo completar|No se confirmó/.test(String(err)))setUncertain(true);
        setRevision(n=>n+1);
      }
    }finally{
      submitLock.current=false;
      if(!controller.signal.aborted)setBusy(false);
    }
  }
  const amount=Number(draft?.amount.replace(',','.'));
  const rate=Number(draft?.rate.replace(',','.'));
  const estimate=draft?.currency==='Bs'?amount/rate:amount;
  const validEstimate=Number.isFinite(estimate)&&estimate>0;
  return <section className="mx-auto max-w-5xl space-y-4 pb-8" aria-labelledby="makd-credit-title">
    <header>
      <h1 id="makd-credit-title" className="text-xl font-bold text-slate-900">Ventas · Crédito</h1>
      <p className="text-sm text-slate-600">Consulta lo que debe cada cliente y registra abonos en su factura original.</p>
      <p className="mt-1 text-xs text-slate-600">Aquí se actualiza el saldo de la factura. No se genera otra venta ni un movimiento de caja o banco.</p>
    </header>
    {notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}
    <div className="flex flex-wrap gap-2">
      <label className="min-w-[220px] flex-1 text-xs font-semibold text-slate-700">Factura o cliente
        <input className={input} value={query} onChange={event=>{setQuery(event.target.value);setPage(0);}} disabled={!!credit} />
      </label>
      <label className="text-xs font-semibold text-slate-700">Estado
        <select className={input} value={status} onChange={event=>{setStatus(event.target.value==='paid'?'paid':'open');setPage(0);}} disabled={!!credit}>
          <option value="open">Con saldo pendiente</option><option value="paid">Pagadas</option>
        </select>
      </label>
      <button type="button" className={button+' self-end'} disabled={loading||!!credit} onClick={()=>setRevision(n=>n+1)}>Actualizar</button>
    </div>
    {loading&&<p role="status" className="text-sm">Cargando facturas a crédito…</p>}
    {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
    {!loading&&!error&&!rows.length&&<p className="text-sm text-slate-600">No hay facturas con ese filtro.</p>}
    {!credit&&<ul className="space-y-2">{rows.map(row=><li key={row.id} className="rounded-xl border bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="font-bold">{row.invoice} · {row.customer}</h2><p className="text-xs text-slate-600">{date(row.issued)} · Total {usd(row.total)} · Abonado {usd(row.paid)}</p></div>
        <div className="flex flex-wrap items-center gap-2"><strong className="text-sm">Saldo {usd(row.balance)}</strong>
          <button type="button" className={button} onClick={()=>select(row,false)}>Historial</button>
          {Number(row.balance)>0&&<button type="button" className={primary} onClick={()=>select(row,true)}>Registrar abono</button>}
        </div>
      </div>
    </li>)}</ul>}
    {!credit&&(page>0||more)&&<nav aria-label="Páginas de Crédito" className="flex items-center gap-2">
      <button type="button" className={button} disabled={page===0||loading} onClick={()=>setPage(n=>Math.max(0,n-1))}>Anterior</button>
      <span className="text-xs">Página {page+1}</span><button type="button" className={button} disabled={!more||loading} onClick={()=>setPage(n=>n+1)}>Siguiente</button>
    </nav>}
    {credit&&<section className="space-y-3 rounded-xl border bg-white p-4" aria-label="Detalle de factura a crédito">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="font-bold">{credit.invoice} · {credit.customer}</h2><p className="text-sm">Saldo al abrir: {usd(credit.balance)}</p></div>
        <button type="button" className={button} disabled={busy} onClick={()=>{setCredit(null);setDraft(null);setRevision(n=>n+1);}}>Volver a facturas</button>
      </header>
      {draft&&<form onSubmit={submit} className="space-y-3">
        <fieldset disabled={busy||uncertain} className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-semibold">Moneda<select className={input} value={draft.currency} onChange={e=>change('currency',e.target.value==='Bs'?'Bs':'USD')}>
            <option value="USD">Dólares (USD)</option><option value="Bs">Bolívares (Bs)</option>
          </select></label>
          <label className="text-xs font-semibold">Monto<input className={input} required inputMode="decimal" maxLength={14} value={draft.amount} onChange={e=>change('amount',e.target.value)}/></label>
          {draft.currency==='Bs'&&<label className="text-xs font-semibold">Tasa aplicada al pago (Bs por USD)
            <input className={input} required inputMode="decimal" maxLength={15} value={draft.rate} onChange={e=>change('rate',e.target.value)}/>
          </label>}
          <label className="text-xs font-semibold">Método<select className={input} value={draft.method} onChange={e=>change('method',e.target.value)}>
            {methodOptions.map(m=><option key={m}>{m}</option>)}
          </select></label>
          <label className="text-xs font-semibold">{draft.method==='Efectivo'?'Referencia (opcional)':'Referencia del pago'}
            <input className={input} required={draft.method!=='Efectivo'} maxLength={100} value={draft.reference} onChange={e=>change('reference',e.target.value)}/>
          </label>
        </fieldset>
        {validEstimate&&<p className="text-sm">Abono estimado: {usd(estimate)}. El saldo definitivo se valida al guardar.</p>}
        {paymentError&&<p role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-900">{paymentError}</p>}
        {uncertain&&<p className="text-sm">Si no ves el abono en el historial, reintenta esta misma solicitud para evitar duplicados.</p>}
        <button type="submit" className={primary} disabled={busy||!validEstimate}>{busy?'Guardando…':uncertain?'Reintentar el mismo abono':'Confirmar abono'}</button>
      </form>}
      <div className="border-t pt-3">
        <h3 className="font-semibold">Historial de abonos</h3>
        {historyError?<p role="alert" className="text-sm text-rose-900">{historyError}</p>:history===null?<p role="status" className="text-sm">Cargando historial…</p>
        :history.length===0?<p className="text-sm text-slate-600">Sin abonos registrados en Crédito.</p>
        :<ul className="divide-y">{history.map((p,i)=><li className="py-2 text-sm" key={i}>
          <strong>{usd(p.amount_usd)}</strong>{Number(p.amount_bs)>0&&` · ${bs(p.amount_bs)} a ${bs(p.exchange_rate)}/USD`} · {p.method} · {date(p.paid_at)}{p.reference&&` · Ref. ${p.reference}`}
        </li>)}</ul>}
      </div>
    </section>}
  </section>;
}

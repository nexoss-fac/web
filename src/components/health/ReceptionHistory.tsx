import React,{useEffect,useRef,useState} from 'react';
import { CLINIC_BILLING,clinicMinorUnits,clinicMoney,clinicPaymentMethods,type ClinicCurrency } from '../../domain/clinicBilling';
type Prior={id:string;patient_name:string;invoice_number:string|null;status:string;method:string|null;currency:ClinicCurrency;amount:string|number;installments:string|number;linked_sale:boolean;created_at:string;paid_at:string|null};
type Entry={id:string;amount:string|number;method:string;paid_at:string;reference:string|null};
const control='rounded-lg border px-3 py-2 text-sm';
const action='rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50';
const date=(value:string)=>new Date(value).toLocaleDateString('es-VE',{timeZone:'America/Caracas'});
const cents=(v:string|number)=>Math.round(Number(v)*100);

export function ReceptionHistory({companyId,patientId}:{companyId:string;patientId?:string}){
 const [q,setQ]=useState(''),[page,setPage]=useState(0),[next,setNext]=useState<number|null>(null);
 const [rows,setRows]=useState<Prior[]>([]),[open,setOpen]=useState(''),[entries,setEntries]=useState<Entry[]>([]);
 const [amount,setAmount]=useState(''),[method,setMethod]=useState<string>('Efectivo'),[reference,setReference]=useState('');
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[revision,refresh]=useState(0);
 const [error,setError]=useState(''),[notice,setNotice]=useState('');
 const request=useRef<{signature:string;id:string}|null>(null);
 const saving=useRef<AbortController|null>(null);
 useEffect(()=>()=>saving.current?.abort(),[]);
 const call=async<T,>(path:string,init:RequestInit={}):Promise<T>=>{
  const r=await fetch(CLINIC_BILLING+'/prior-payments'+path,{...init,cache:'no-store',headers:{'X-Company-Id':companyId,'Content-Type':'application/json'}});
  const data=await r.json().catch(()=>null);
  if(!r.ok||!data)throw new Error(data?.error||'No se pudo consultar Recepción.');
  return data;
 };
 useEffect(()=>{
  const c=new AbortController();setLoading(true);setRows([]);setNext(null);
  void call<{items:Prior[];nextOffset:number|null}>('?'+new URLSearchParams({q,offset:String(page),...(patientId?{patientId}:{})}),{signal:c.signal})
   .then(v=>{if(!c.signal.aborted){setRows(v.items);setNext(v.nextOffset);}})
   .catch(e=>{if(!c.signal.aborted)setError(e.message);}).finally(()=>{if(!c.signal.aborted)setLoading(false);});
  return ()=>c.abort();
 },[companyId,q,page,revision,patientId]);
 useEffect(()=>{
  setEntries([]);if(!open)return;
  const c=new AbortController();
  void call<{items:Entry[]}>('/'+encodeURIComponent(open)+'/receipts',{signal:c.signal})
   .then(v=>{if(!c.signal.aborted)setEntries(v.items);}).catch(e=>{if(!c.signal.aborted)setError(e.message);});
  return ()=>c.abort();
 },[companyId,open,revision]);
 const save=async(e:React.FormEvent,id:string,balance:number)=>{
  e.preventDefault(); const n=clinicMinorUnits(amount);
  if(saving.current||n===null||n>balance)return;
  const signature=JSON.stringify([id,n,method,reference.trim()]);
  if(request.current?.signature!==signature)request.current={signature,id:crypto.randomUUID()};
  const c=new AbortController();saving.current=c;setBusy(true);setError('');setNotice('');
  try{
   await call('/'+encodeURIComponent(id)+'/receipts',{method:'POST',signal:c.signal,body:JSON.stringify({amount,method,reference,requestId:request.current.id})});
   if(!c.signal.aborted){request.current=null;setAmount('');setReference('');setNotice('Abono registrado.');refresh(x=>x+1);}
  }catch(e){if(!c.signal.aborted)setError((e as Error).message);}
  finally{saving.current=null;if(!c.signal.aborted)setBusy(false);}
 };
 const needsReference=['Pago móvil','Transferencia','Tarjeta'].includes(method);
 return <section className="space-y-3" aria-label="Pagos anteriores de la clínica">
  <p className="text-sm text-slate-700">Son los registros que antes aparecían en Salud y bienestar → Pagos. Se conservan sin emitir otra factura.</p>
  {!patientId&&<label className="grid gap-1 text-sm sm:max-w-md">Buscar paciente o número de factura
   <input className={control} value={q} disabled={busy} maxLength={120} onChange={e=>{setQ(e.target.value);setPage(0);setOpen('');setError('');setNotice('');}}/>
  </label>}
  {error&&<p role="alert" className="text-rose-700">{error}</p>}
  {notice&&<p role="status" className="text-teal-800">{notice}</p>}
  {loading?<p role="status">Cargando historial…</p>:!rows.length&&!error?<p>No hay pagos anteriores que coincidan.</p>:null}
  {rows.map(p=>{
   const total=cents(p.amount), partial=cents(p.installments);
   const hasExcess=partial>total;
   const active=p.status==='pending'||p.status==='paid';
   const balance=p.status==='pending'?Math.max(0,total-partial):0;
   const state=p.linked_sale?'Vinculado a una venta':!active?(p.status==='refunded'?'Reembolsado':'Anulado'):!balance?'Pagado':partial>0?'Parcial':'Pendiente';
   return <article key={p.id} className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
    <h3 className="font-semibold">{p.patient_name}{p.invoice_number?' · '+p.invoice_number:''}</h3>
    <p className="text-sm">{date(p.created_at)} · {state} · Importe original {clinicMoney(total,p.currency)}</p>
    {hasExcess&&<p className="rounded-lg bg-amber-50 p-2 text-sm font-semibold text-amber-900" role="note">Revisar abonos: el historial suma {clinicMoney(partial,p.currency)} y excede el importe original por {clinicMoney(partial-total,p.currency)}. No se ajustó ningún pago.</p>}
    {active&&!p.linked_sale&&!hasExcess&&<p className="text-sm">Pagado: {clinicMoney(p.status==='paid'?total:Math.min(total,partial),p.currency)} · Saldo: {clinicMoney(balance,p.currency)}</p>}
    {p.paid_at&&p.method&&<p className="text-sm">Pago original: {date(p.paid_at)} · {p.method}</p>}
    {p.linked_sale&&<p className="text-sm">Consulta el saldo y cobra en la factura original. Aquí solo se muestra el historial.</p>}
    <button className={action} type="button" disabled={busy} aria-expanded={open===p.id} onClick={()=>{setOpen(open===p.id?'':p.id);setAmount('');setReference('');setError('');setNotice('');}}>{open===p.id?'Cerrar detalle':'Ver historial y abonos'}</button>
    {open===p.id&&<>
     <ul className="text-sm">{entries.map(i=><li key={i.id}>{date(i.paid_at)} · {clinicMoney(cents(i.amount),p.currency)} · {i.method}{i.reference?' · Ref. '+i.reference:''}</li>)}</ul>
     {p.status==='pending'&&!p.linked_sale&&balance>0&&<form className="grid gap-2 sm:grid-cols-3" onSubmit={e=>void save(e,p.id,balance)}>
      <label className="grid text-sm">Monto ({p.currency})<input className={control} required inputMode="decimal" disabled={busy} value={amount} onChange={e=>setAmount(e.target.value)}/></label>
      <label className="grid text-sm">Método<select className={control} value={method} disabled={busy} onChange={e=>setMethod(e.target.value)}>{clinicPaymentMethods.map(m=><option key={m}>{m}</option>)}</select></label>
      <label className="grid text-sm">Referencia{needsReference?' (obligatoria)':''}<input className={control} maxLength={120} required={needsReference} disabled={busy} value={reference} onChange={e=>setReference(e.target.value)}/></label>
      <button className={action} disabled={busy||!clinicMinorUnits(amount)||(clinicMinorUnits(amount)??0)>balance||(needsReference&&!reference.trim())}>Confirmar abono</button>
     </form>}
    </>}
   </article>;
  })}
  <div className="flex gap-2">
   {page>0&&<button className={action} disabled={busy||loading} onClick={()=>{setOpen('');setPage(Math.max(0,page-30));}}>Anterior</button>}
   {next!==null&&<button className={action} disabled={busy||loading} onClick={()=>{setOpen('');setPage(next);}}>Siguiente</button>}
  </div>
 </section>;
}

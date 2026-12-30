import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Receipt, Search, X } from 'lucide-react';
import { useStore } from '../../context/StoreContext';

type Currency='USD'|'Bs';
type Obligation={invoiceId:string;kind:'supplier'|'freight';name:string;document:string;date:string;currency:Currency;total:number;paid:number;balance:number};
type Account={id:string;nombre:string;moneda:Currency;saldo:number};
type Payment={id:string;invoice_id:string;obligation:string;invoice_currency:Currency;invoice_amount:number|string;account_currency:Currency;account_amount:number|string;account_name:string;payment_date:string;reference:string;accounting_entry_id:string};
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const money=(value:number|string, currency:Currency)=>`${currency==='USD'?'$':'Bs '} ${Number(value).toLocaleString('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const round=(value:number)=>Math.round((value+Number.EPSILON)*100)/100;

export function PurchasePaymentsModal({companyId,onClose,onPaid}:{companyId:string;onClose:()=>void;onPaid:()=>Promise<void>}) {
  const { exchangeRate }=useStore();
  const [query,setQuery]=useState('');
  const [rows,setRows]=useState<Obligation[]>([]);
  const [accounts,setAccounts]=useState<Account[]>([]);
  const [payments,setPayments]=useState<Payment[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [selection,setSelection]=useState<Obligation|null>(null);
  const [amount,setAmount]=useState('');
  const [accountId,setAccountId]=useState('');
  const [date,setDate]=useState(today);
  const [rate,setRate]=useState(String(exchangeRate||''));
  const [reference,setReference]=useState('');
  const [review,setReview]=useState(false);
  const [saving,setSaving]=useState(false);
  const pending=useRef<{body:string;requestId:string}|null>(null);
  const saveInFlight=useRef(false), sequence=useRef(0), mounted=useRef(true);
  const headers={'Content-Type':'application/json','X-Company-Id':companyId};
  const scopeCurrent=()=>mounted.current && localStorage.getItem('nexoss_active_company_id')===companyId;
  const load=async(search=query)=>{
    const id=++sequence.current;
    setLoading(true);setError('');
    try {
      const response=await fetch('/api/purchases/payments?q='+encodeURIComponent(search),{headers,cache:'no-store'});
      const body=await response.json();
      if(!scopeCurrent()||id!==sequence.current)return;
      if(!response.ok||!body.success)throw new Error(body.error||'No se pudieron cargar las facturas.');
      setRows(body.obligations||[]);setAccounts(body.accounts||[]);setPayments(body.payments||[]);
      setSelection(prev=>prev&&(body.obligations||[]).find((row:Obligation)=>row.invoiceId===prev.invoiceId&&row.kind===prev.kind) || null);
    }catch(e:any){if(scopeCurrent()&&id===sequence.current)setError(e.message||'No se pudieron cargar las facturas.');}
    finally{if(scopeCurrent()&&id===sequence.current)setLoading(false);}
  };
  useEffect(()=>{mounted.current=true;void load('');return ()=>{mounted.current=false;++sequence.current;};},[companyId]);
  const account=accounts.find(a=>a.id===accountId);
  const amountValue=Number(amount), rateValue=Number(rate);
  const accountAmount=account&&selection&&rateValue>0
    ? selection.currency===account.moneda?amountValue
      : round(selection.currency==='USD'?amountValue*rateValue:amountValue/rateValue):0;
  const valid=!!selection&&!!account&&Number.isFinite(amountValue)&&amountValue>0&&amountValue<=selection.balance
    &&Math.abs(amountValue-round(amountValue))<1e-7&&Number.isFinite(rateValue)&&rateValue>0&&rateValue<=1e7
    &&date>=selection.date&&date<=today()&&/[a-z0-9]/i.test(reference)&&reference.trim().length<=60&&accountAmount>0;
  const choose=(row:Obligation)=>{
    setSelection(row);setAmount(row.balance>0?row.balance.toFixed(2):'');setAccountId('');
    setDate(today());setRate(String(exchangeRate||''));setReference('');setError('');setNotice('');setReview(false);pending.current=null;
  };
  const change=()=>{setReview(false);setNotice('');};
  const save=async()=>{
    if(!selection||!valid||!review||saveInFlight.current||!scopeCurrent())return;
    const payload={invoiceId:selection.invoiceId,obligation:selection.kind,accountId,amount:amountValue,exchangeRate:rateValue,date,reference:reference.trim()};
    const serialized=JSON.stringify(payload);
    if(pending.current?.body!==serialized)pending.current={body:serialized,requestId:crypto.randomUUID()};
    const requestId=pending.current.requestId;
    saveInFlight.current=true;setSaving(true);setError('');
    try {
      const response=await fetch('/api/purchases/payments',{method:'POST',headers,body:JSON.stringify({...payload,requestId})});
      const body=await response.json();
      if(!scopeCurrent())return;
      if(!response.ok||!body.saved)throw new Error(body.error||'No se confirmó el pago.');
      setNotice('Pago registrado y asiento generado. No se modificó el inventario ni se añadió un gasto operativo.');
      pending.current=null;setReview(false);setReference('');setAmount('');setSelection(null);
      await load();
      await onPaid();
    }catch(e:any){if(scopeCurrent())setError(e.message||'No se confirmó el pago. Revisa antes de reintentar.');}
    finally{saveInFlight.current=false;if(scopeCurrent())setSaving(false);}
  };
  return <div className="fixed inset-0 z-[85] bg-slate-900/60 flex items-center justify-center p-2 sm:p-4" role="dialog" aria-modal="true" aria-label="Facturas de compra y pagos">
    <section className="w-full max-w-5xl max-h-[94dvh] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden">
      <header className="p-4 border-b flex items-center gap-2 justify-between shrink-0">
        <div><h2 className="font-bold text-lg text-slate-900 flex gap-2 items-center"><Receipt className="w-5 h-5 text-indigo-600"/>Facturas y pagos de compras</h2>
          <p className="text-xs text-slate-500">Cuentas por pagar · Flete separado · Historial</p></div>
        <button type="button" className="p-2 rounded-lg hover:bg-slate-100" aria-label="Cerrar pagos" disabled={saving} onClick={onClose}><X/></button>
      </header>
      <div className="overflow-y-auto min-h-0 p-4 space-y-3">
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">Registra únicamente pagos ya realizados. Si una compra histórica fue pagada por otra vía o registrada como gasto/asiento manual, concilia ese comprobante antes de registrar otro débito. No se envía dinero.</p>
        <form className="flex gap-2" onSubmit={e=>{e.preventDefault();void load();}}>
          <label className="sr-only" htmlFor="purchase-payment-search">Buscar proveedor, factura o transportista</label>
          <input id="purchase-payment-search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Proveedor, factura o transportista" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"/>
          <button className="shrink-0 flex items-center gap-1 bg-indigo-600 text-white rounded-lg px-3 text-sm font-bold" disabled={loading||saving}><Search className="w-4 h-4"/>Buscar</button>
        </form>
        {error&&<p role="alert" className="rounded-lg bg-rose-50 border border-rose-200 text-rose-800 p-3 text-sm">{error}</p>}
        {notice&&<p role="status" className="rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 p-3 text-sm flex gap-2"><CheckCircle2 className="w-4 h-4 shrink-0"/>{notice}</p>}
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-2">
            <h3 className="font-bold text-sm text-slate-600">Facturas confirmadas (hasta 100 resultados)</h3>
            {loading&&<p className="text-sm text-slate-500">Cargando…</p>}
            {!loading&&!rows.length&&<p className="text-sm text-slate-500">No hay facturas de compra confirmadas.</p>}
            {rows.map(row=>{
              const selected=selection?.invoiceId===row.invoiceId&&selection.kind===row.kind;
              return <button key={row.invoiceId+row.kind} type="button" className={`w-full p-3 rounded-xl border text-left text-sm ${selected?'border-indigo-600 bg-indigo-50':'border-slate-200 hover:bg-slate-50'}`} onClick={()=>choose(row)} disabled={saving||loading}>
                <div className="flex justify-between gap-2"><b>{row.name}</b><span className={`text-xs font-bold px-2 py-0.5 rounded ${row.balance<=0?'bg-emerald-100 text-emerald-800':row.paid>0?'bg-amber-100 text-amber-800':'bg-slate-100'}`}>{row.balance<=0?'Pagado':row.paid>0?'Abono':'Crédito pendiente'}</span></div>
                <p className="text-xs text-slate-500">{row.kind==='freight'?'Flete por pagar':'Factura de proveedor'} {row.document} · {row.date}</p>
                <div className="mt-2 flex justify-between text-xs"><span>Total {money(row.total,row.currency)}</span><b>Saldo {money(row.balance,row.currency)}</b></div>
              </button>;
            })}
          </div>
          <div className="space-y-3">
            {selection&&<>
              <div className="rounded-xl border border-slate-200 p-3 space-y-3">
                <h3 className="font-bold text-sm text-slate-900">{selection.kind==='freight'?'Registrar pago de envío':'Registrar pago al proveedor'}</h3>
                <p className="text-sm">{selection.name} · Saldo {money(selection.balance,selection.currency)}</p>
                {selection.balance>0&&<>
                  <fieldset className="grid sm:grid-cols-2 gap-3" disabled={saving||loading||review}>
                    <label className="text-xs font-bold sm:col-span-2">Cuenta pagadora<select value={accountId} onChange={e=>{setAccountId(e.target.value);change();}} className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm bg-white"><option value="">Selecciona cuenta</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.nombre} ({a.moneda})</option>)}</select></label>
                    <label className="text-xs font-bold">Fecha de pago<input type="date" value={date} min={selection.date} max={today()} onChange={e=>{setDate(e.target.value);setRate(e.target.value===today()?String(exchangeRate||''):'');change();}} className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm"/></label>
                    <label className="text-xs font-bold">Tasa BCV de la fecha<input type="number" min="0.0001" step="0.0001" value={rate} onChange={e=>{setRate(e.target.value);change();}} className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm"/></label>
                    <label className="text-xs font-bold">Aplicar ({selection.currency})<input type="number" min="0.01" step="0.01" max={selection.balance} value={amount} onChange={e=>{setAmount(e.target.value);change();}} className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm"/></label>
                    <label className="text-xs font-bold">Referencia o comprobante<input value={reference} maxLength={60} onChange={e=>{setReference(e.target.value);change();}} className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm"/></label>
                  </fieldset>
                  {account&&accountAmount>0&&<div className="rounded-lg bg-slate-50 p-2.5 text-xs"><b>Salida: {money(accountAmount,account.moneda)}</b><p>Saldo registrado de esa cuenta: {money(account.saldo,account.moneda)}</p>
                    {account.saldo<accountAmount&&<p className="text-amber-800 font-bold">El saldo local quedará negativo. Registra solo si el pago ya fue realizado.</p>}</div>}
                  {!review?<button type="button" disabled={!valid||saving||loading} onClick={()=>setReview(true)} className="w-full py-3 rounded-lg bg-indigo-600 text-white text-sm font-bold disabled:bg-slate-300">Revisar {amountValue===selection.balance?'pago total':'abono'}</button>
                    :<div className="rounded-xl bg-indigo-50 border border-indigo-200 p-3 space-y-2"><p className="text-sm font-bold">Confirma el pago ya realizado: {money(amountValue,selection.currency)}, referencia {reference}.</p><p className="text-xs">Se registrará el débito en {account?.nombre}, se reducirá el saldo pendiente y se generará un asiento. No se ejecutará una transferencia.</p><div className="flex gap-2"><button type="button" disabled={saving} onClick={()=>setReview(false)} className="flex-1 border rounded-lg bg-white py-2 font-semibold text-sm">Editar</button><button type="button" disabled={saving||!valid} onClick={()=>void save()} className="flex-1 rounded-lg bg-emerald-600 text-white py-2 font-bold text-sm">{saving?'Registrando…':'Confirmar pago'}</button></div></div>}
                </>}
              </div>
              <div className="rounded-xl border border-slate-200 p-3 space-y-2"><h3 className="font-bold text-sm">Historial de pagos</h3>
                {payments.filter(p=>p.invoice_id===selection.invoiceId&&p.obligation===selection.kind).length===0&&<p className="text-xs text-slate-500">Aún no hay pagos vinculados.</p>}
                {payments.filter(p=>p.invoice_id===selection.invoiceId&&p.obligation===selection.kind).map(p=><div key={p.id} className="text-xs border-t pt-2"><b>{money(p.invoice_amount,p.invoice_currency)} · {p.payment_date}</b><p>{p.account_name} · {money(p.account_amount,p.account_currency)} · Ref. {p.reference}</p><p className="text-slate-500">Asiento {p.accounting_entry_id}</p></div>)}
              </div>
            </>}
            {!selection&&<p className="text-sm text-slate-500 pt-6">Selecciona una factura o un flete para revisar su saldo y registrar el pago.</p>}
          </div>
        </div>
      </div>
    </section>
  </div>;
}

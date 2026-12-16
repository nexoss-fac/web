import React,{useEffect,useRef,useState} from 'react';
import {clinicMoney,type ClinicCurrency} from '../../domain/clinicBilling';

type Basis='collected'|'invoiced';
type Professional={id:string;name:string;basis:Basis|null;rate_bps:number|null};
type FeeRow={professional_id:string;professional:string;currency:ClinicCurrency;basis:Basis;issued:string;invoiced:string;collected:string;earned:string};
const field='rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const action='rounded-lg bg-[#102b4c] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50';
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const label=(basis:Basis)=>basis==='invoiced'?'Sobre lo facturado':'Sobre lo cobrado';

export function ProfessionalFees({companyId,request}:{companyId:string;request:<T>(id:string,path:string,init?:RequestInit)=>Promise<T>}){
 const [list,setList]=useState<Professional[]>([]);
 const [id,setId]=useState('');
 const [basis,setBasis]=useState<Basis>('collected');
 const [percentage,setPercentage]=useState('');
 const [from,setFrom]=useState(()=>today().slice(0,8)+'01');
 const [to,setTo]=useState(today);
 const [report,setReport]=useState<{from:string;to:string;rows:FeeRow[]}|null>(null);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [busy,setBusy]=useState(false);
 const [loading,setLoading]=useState(true);
 const scope=useRef<AbortController|null>(null);
 useEffect(()=>{
  const c=new AbortController();scope.current=c;
  void request<{professionals:Professional[]}>(companyId,'/professional-fees/settings',{signal:c.signal})
   .then(r=>{if(!c.signal.aborted)setList(r.professionals);})
   .catch(e=>{if(!c.signal.aborted)setError(e.message);})
   .finally(()=>{if(!c.signal.aborted)setLoading(false);});
  return()=>c.abort();
 },[companyId,request]);
 const run=async(work:(signal:AbortSignal)=>Promise<void>)=>{
  const signal=scope.current?.signal;if(!signal||signal.aborted||busy)return;
  setError('');setNotice('');setBusy(true);
  try{await work(signal);}catch(e){if(!signal.aborted)setError((e as Error).message);}
  finally{if(!signal.aborted)setBusy(false);}
 };
 return <section className="space-y-4" aria-label="Honorarios profesionales">
  <p className="text-sm">Cada profesional puede tener su propia modalidad. Los cambios se aplican desde la próxima cuenta emitida con ese profesional.</p>
  {error&&<p role="alert" className="text-rose-700">{error}</p>}
  {notice&&<p role="status" className="text-teal-800">{notice}</p>}
  {loading?<p role="status">Cargando profesionales…</p>:!list.length?<p>No hay perfiles profesionales disponibles en esta clínica.</p>:<form className="flex flex-wrap items-end gap-3 rounded-xl border p-3" onSubmit={e=>{e.preventDefault();void run(async signal=>{
   const pct=percentage.trim().replace(',','.');
   if(!/^\d{1,3}(\.\d{1,2})?$/.test(pct)||Number(pct)>100)throw new Error('Escribe un porcentaje entre 0 y 100, con hasta dos decimales.');
   const rateBps=Math.round(Number(pct)*100);
   await request(companyId,'/professional-fees/settings',{signal,method:'PUT',body:JSON.stringify({professionalId:id,basis,rateBps})});
   if(!signal.aborted){setList(old=>old.map(p=>p.id===id?{...p,basis,rate_bps:rateBps}:p));setNotice('Configuración guardada para futuras cuentas.');}
  });}}>
   <label className="grid gap-1 text-sm">Profesional<select className={field} value={id} required disabled={busy} onChange={e=>{
    const p=list.find(x=>x.id===e.target.value);setId(e.target.value);setBasis(p?.basis??'collected');setPercentage(p?.rate_bps==null?'':String(p.rate_bps/100));
   }}><option value="">Selecciona un profesional</option>{list.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <label className="grid gap-1 text-sm">Modalidad<select className={field} disabled={busy||!id} value={basis} onChange={e=>setBasis(e.target.value as Basis)}>
    <option value="collected">Sobre lo cobrado (cada abono)</option><option value="invoiced">Sobre lo facturado (al emitir)</option>
   </select></label>
   <label className="grid gap-1 text-sm">Porcentaje (%)<input className={field} inputMode="decimal" required maxLength={6} disabled={busy||!id} value={percentage} onChange={e=>setPercentage(e.target.value)}/></label>
   <button className={action} disabled={busy||!id}>Guardar modalidad</button>
  </form>}
  <form className="flex flex-wrap items-end gap-3 rounded-xl border p-3" onSubmit={e=>{e.preventDefault();void run(async signal=>{
   setReport(null);
   const result=await request<{rows:FeeRow[]}>(companyId,'/professional-fees/report?'+new URLSearchParams({from,to}),{signal});
   if(!signal.aborted)setReport({from,to,rows:result.rows});
  });}}>
   <label className="grid gap-1 text-sm">Desde<input type="date" required className={field} value={from} onChange={e=>setFrom(e.target.value)} disabled={busy}/></label>
   <label className="grid gap-1 text-sm">Hasta<input type="date" required className={field} min={from} value={to} onChange={e=>setTo(e.target.value)} disabled={busy}/></label>
   <button className={action} disabled={busy}>Consultar honorarios</button>
  </form>
  {report&&<div className="space-y-2">
    <p className="text-sm">Del {report.from} al {report.to}. Solo incluye cuentas clínicas asociadas; no registra ni transfiere pagos al profesional.</p>
    {report.rows.length===0?<p>No se generaron honorarios ni hubo movimientos asociados en este período.</p>:report.rows.map(r=><section key={[r.professional_id,r.currency,r.basis].join(':')} className="rounded-xl border p-3">
     <h3 className="font-semibold">{r.professional} · {r.currency} · {label(r.basis)}</h3>
     <p className="text-sm">{r.issued} cuentas emitidas · Facturado {clinicMoney(Number(r.invoiced),r.currency)} · Cobrado {clinicMoney(Number(r.collected),r.currency)}</p>
     <p className="font-semibold">Honorarios generados: {clinicMoney(Number(r.earned),r.currency)}</p>
    </section>)}
  </div>}
 </section>;
}

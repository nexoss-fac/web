import {DentalActaSignaturePanel} from './DentalActaSignaturePanel';
import {useEffect,useRef,useState} from 'react';
import {clinicCurrencies,clinicMinorUnits,clinicMoney} from '../../domain/clinicBilling';
import {blankPlan,caracasDay,DENTAL_PLAN_LIMIT,dentalPlanPath,dentalPlanStatuses,normalizeDentalPlan,planCharge,planTotal,type DentalPlan,type Dispatch,type PlanRow,type PlanVersion} from '../../domain/dentalPlan';
import {openDentalPlanActa,type PrintIdentity} from './dentalPlanPrint';
type Revision={revision:number;saved_at:string;author_name:string};
type PlanEnvelope={record:PlanVersion|null;history:Revision[];nextBefore:number|null;sent:Dispatch[]};
const input='w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm disabled:bg-slate-100';
const action='rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50';
const statusKeys=Object.keys(dentalPlanStatuses) as PlanRow['status'][];
type Props={companyId:string;patientId:string;isDoctor:boolean;services:string[];print:PrintIdentity;brandLoading:boolean};

export function DentalPlanPanel({companyId,patientId,isDoctor,services,print,brandLoading}:Props){
 const [data,setData]=useState<PlanEnvelope|null>(null),[draft,setDraft]=useState(blankPlan),[historical,setHistorical]=useState<PlanVersion|null>(null);
 const [ids,setIds]=useState<string[]>([]),[busy,setBusy]=useState(true),[error,setError]=useState(''),[message,setMessage]=useState('');
 const [confirmSend,setConfirmSend]=useState(false);
 const controller=useRef<AbortController|null>(null), requestLock=useRef(false);
 const path=dentalPlanPath(patientId);
 const revision=data?.record?.revision??0;
 const changed=JSON.stringify(draft)!==JSON.stringify(data?.record?.plan??blankPlan());
 const selected=planCharge(draft,ids,data?.sent??[],caracasDay());
 const sentRows=new Set(data?.sent.map(x=>x.row_id));
 const canEdit=isDoctor&&!busy&&!historical;
 const normalized=normalizeDentalPlan(draft);
 const saved=historical??data?.record;
 const tableRows=historical?.plan.rows??draft.rows;

 async function request<T>(url:string,signal:AbortSignal,body?:object):Promise<T>{
  const response=await fetch(url,{method:body?'POST':'GET',signal,headers:{'x-company-id':companyId,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'No se pudo completar la operación.');
  return result as T;
 }
 function apply(result:PlanEnvelope){
  setData(result);setDraft(result.record?.plan??blankPlan());setIds([]);setHistorical(null);setConfirmSend(false);
 }
 function run(step:(signal:AbortSignal)=>Promise<void>){
  if(requestLock.current)return;
  requestLock.current=true;
  const c=new AbortController();controller.current=c;
  setBusy(true);setError('');setMessage('');
  void step(c.signal).catch(e=>{if(!c.signal.aborted)setError(e instanceof TypeError?'No se pudo conectar. Si estabas enviando, recarga el plan antes de reintentar.':e.message);})
    .finally(()=>{if(controller.current===c){requestLock.current=false;setBusy(false);}});
 }
 useEffect(()=>{
  run(async s=>{const result=await request<PlanEnvelope>(path,s);if(!s.aborted)apply(result);});
  return ()=>{controller.current?.abort();controller.current=null;requestLock.current=false;};
 },[path,companyId]);
 function change<K extends keyof DentalPlan>(key:K,value:DentalPlan[K]){
  setConfirmSend(false);setDraft(p=>({...p,[key]:value}));
 }
 function rowChange(id:string,partial:Partial<PlanRow>){
  setConfirmSend(false);setDraft(p=>({...p,rows:p.rows.map(r=>r.id===id?{...r,...partial}:r)}));
 }
 function reload(force=false){
  if(changed&&!force&&!window.confirm('¿Descartar los cambios sin guardar de este plan?'))return;
  run(async s=>{const result=await request<PlanEnvelope>(path,s);if(!s.aborted)apply(result);});
 }
 function save(){
  if(!canEdit||!normalized)return;
  run(async s=>{
   const result=await request<{record:PlanVersion}>(path,s,{revision,plan:normalized});
   if(!s.aborted){
    setData(prev=>prev&&{...prev,record:result.record,history:[{revision:result.record.revision,saved_at:result.record.saved_at,author_name:result.record.author.fullName},...prev.history]});
    setDraft(result.record.plan);setIds([]);setMessage('Versión guardada.');setConfirmSend(false);
   }
  });
 }
 function dispatch(){
  if(!canEdit||changed||!selected||!confirmSend)return;
  run(async s=>{
   await request<{chargeId:string}>(path+'/dispatch',s,{revision,ids});
   if(!s.aborted){setIds([]);setConfirmSend(false);}
   try{
    const updated=await request<PlanEnvelope>(path,s);
    if(!s.aborted){apply(updated);setMessage('Presupuesto enviado a Recepción → Facturación → Pendientes. No se emitió ninguna factura.');}
   }catch{
    if(!s.aborted)setMessage('Envío confirmado. Recarga el plan para actualizar el estado de los ítems.');
   }
  });
 }
 const shown=historical?.plan??draft;
 return <section className="space-y-4 rounded-xl border border-teal-100 bg-teal-50/40 p-4" aria-label="Plan odontológico por etapas">
  <header className="flex flex-wrap items-start justify-between gap-2"><div><h4 className="font-semibold">Plan por etapas y acta</h4><p className="text-sm text-slate-600">La constancia no sustituye el consentimiento informado. Recepción no ve notas clínicas ni piezas.</p></div>
   <button className={action} type="button" disabled={busy} onClick={()=>reload()}>Recargar plan</button></header>
  {error&&<p role="alert" className="text-sm text-rose-800">{error}</p>}{message&&<p role="status" className="text-sm text-teal-900">{message}</p>}
  {!data?(busy?<p role="status">Cargando plan…</p>:null):<>
   <p className="text-sm text-slate-700">{historical?`Consultando versión ${historical.revision}`:revision?`Versión guardada ${revision}`:'Aún no hay plan guardado.'}{changed?' · Cambios sin guardar':''}</p>
   <datalist id="dental-plan-services">{services.map(s=><option key={s} value={s}/>)}</datalist>
   <div className="space-y-2">{tableRows.map((r,i)=>{
     const sent=sentRows.has(r.id);
     return <fieldset key={r.id} className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 text-xs md:grid-cols-[4rem_1fr_2fr_1fr_1fr]" disabled={!canEdit}>
      <legend className="px-1 font-semibold">Ítem {i+1}{sent?' · Enviado a recepción':''}</legend>
      <label>Etapa<input className={input} type="number" min="1" max="99" value={r.stage||''} onChange={e=>rowChange(r.id,{stage:Number(e.target.value)})}/></label>
      <label>Pieza o zona<input className={input} value={r.zone} maxLength={80} onChange={e=>rowChange(r.id,{zone:e.target.value})}/></label>
      <label>Procedimiento (sin notas clínicas)<input className={input} list="dental-plan-services" disabled={sent} value={r.service} maxLength={120} onChange={e=>rowChange(r.id,{service:e.target.value})}/></label>
      <label>Estado<select className={input} value={r.status} onChange={e=>rowChange(r.id,{status:e.target.value as PlanRow['status']})}>{statusKeys.map(k=><option key={k} value={k}>{dentalPlanStatuses[k]}</option>)}</select></label>
      <label>Monto<input className={input} inputMode="decimal" disabled={sent} value={r.price} maxLength={12} placeholder="Por definir" onChange={e=>rowChange(r.id,{price:e.target.value})}/></label>
      {canEdit&&!sent&&<button className="justify-self-start text-rose-800" type="button" onClick={()=>change('rows',draft.rows.filter(item=>item.id!==r.id))}>Quitar ítem {i+1}</button>}
      {canEdit&&!changed&&!sent&&r.status==='accepted'&&clinicMinorUnits(r.price)!==null&&<label className="md:col-span-3"><input type="checkbox" checked={ids.includes(r.id)} onChange={e=>{setConfirmSend(false);setIds(prev=>e.target.checked?[...prev,r.id]:prev.filter(id=>id!==r.id));}}/> Seleccionar ítem {i+1} para recepción</label>}
     </fieldset>;
   })}</div>
   {canEdit&&<button className={action} type="button" disabled={draft.rows.length>=DENTAL_PLAN_LIMIT} onClick={()=>change('rows',[...draft.rows,{id:crypto.randomUUID(),stage:draft.rows.at(-1)?.stage||1,zone:'',service:'',status:'proposed',price:''}])}>Añadir ítem</button>}
   <fieldset disabled={!canEdit} className="grid gap-3 text-sm sm:grid-cols-3">
    <label>Moneda<select className={input} disabled={sentRows.size>0} value={shown.currency} onChange={e=>change('currency',e.target.value as DentalPlan['currency'])}>{clinicCurrencies.map(c=><option key={c}>{c}</option>)}</select></label>
    <label>Vigencia del presupuesto<input className={input} type="date" value={shown.validUntil} onChange={e=>change('validUntil',e.target.value)}/></label>
    <label>Fecha de seguimiento<input className={input} type="date" value={shown.followUp} onChange={e=>change('followUp',e.target.value)}/></label>
    <label className="sm:col-span-3">Qué incluye / qué se cobra aparte<textarea className={input} maxLength={1800} value={shown.scope} onChange={e=>change('scope',e.target.value)}/></label>
   </fieldset>
   <p className="text-sm"><strong>Total estimado de los ítems con precio:</strong> {clinicMoney(planTotal(shown.rows),shown.currency)}{shown.rows.some(r=>!r.price)?' · Hay ítems por cotizar.':''}</p>
   <details className="rounded-lg border bg-white p-3"><summary className="cursor-pointer font-semibold">Datos para el acta</summary><p className="my-2 text-sm text-slate-600">Si firma el paciente, el acta toma su nombre y documento del expediente. Si firma un representante, completa estos datos.</p>
    <fieldset disabled={!canEdit} className="grid gap-2 text-sm sm:grid-cols-3">
     <label>Nombre del representante<input className={input} maxLength={180} value={shown.signer} onChange={e=>change('signer',e.target.value)}/></label>
     <label>Documento del representante<input className={input} maxLength={40} value={shown.signerDocument} onChange={e=>change('signerDocument',e.target.value)}/></label>
     <label>Vínculo<input className={input} maxLength={90} value={shown.signerRelation} onChange={e=>change('signerRelation',e.target.value)}/></label>
     <label className="sm:col-span-3">Preguntas, aclaraciones o decisión<textarea className={input} maxLength={1800} value={shown.clarification} onChange={e=>change('clarification',e.target.value)}/></label>
    </fieldset>
   </details>
   <div className="flex flex-wrap gap-2">
    {isDoctor&&!historical&&<button className={action} type="button" disabled={!canEdit||!changed||!normalized} onClick={save}>Guardar versión</button>}
    {saved&&<button className={action} type="button" disabled={busy||brandLoading||(!historical&&changed)} onClick={()=>{if(!openDentalPlanActa(saved,print))setError('No se pudo abrir el acta. Permite las ventanas emergentes de NEXOSS.');}}>Ver acta e imprimir</button>}
    {historical&&<button className={action} type="button" disabled={busy} onClick={()=>setHistorical(null)}>Volver a versión actual</button>}
    {ids.length>0&&!historical&&!changed&&<button className={action} type="button" disabled={!canEdit||!selected} onClick={()=>setConfirmSend(true)}>Revisar envío a recepción</button>}
   </div>
   {ids.length>0&&!selected&&!changed&&<p className="text-sm">Para enviar, el presupuesto debe tener una fecha de vigencia que no haya vencido.</p>}
   {confirmSend&&selected&&!changed&&!historical&&<div className="rounded-lg border border-teal-300 bg-white p-3 text-sm">
     <p>Recepción recibirá {selected.lines.length} concepto(s) por {clinicMoney(selected.total,shown.currency)}. Esto no emite una factura.</p>
     <div className="mt-2 flex gap-2"><button className={action} type="button" disabled={!canEdit} onClick={dispatch}>Confirmar envío</button><button className={action} type="button" disabled={busy} onClick={()=>setConfirmSend(false)}>Cancelar</button></div>
   </div>}
   {saved&&<DentalActaSignaturePanel key={companyId+'/'+patientId+'/'+saved.revision} path={path} company={companyId} revision={saved.revision} currentDoctor={isDoctor} eligible={!historical&&!changed}/>}
   {!!data.history.length&&<details><summary className="cursor-pointer text-sm font-semibold">Historial de versiones</summary><ul className="space-y-1 pt-2">
    {data.history.map(h=><li key={h.revision}><button className={action} type="button" disabled={busy} onClick={()=>run(async s=>{const result=await request<PlanEnvelope>(path+'?revision='+h.revision,s);if(!s.aborted){setHistorical(result.record);setConfirmSend(false);}})}>Versión {h.revision} · {new Date(h.saved_at).toLocaleString('es-VE',{timeZone:'America/Caracas'})} · {h.author_name}</button></li>)}
   </ul>{data.nextBefore&&<button className={action} type="button" disabled={busy} onClick={()=>run(async s=>{const result=await request<PlanEnvelope>(path+'?before='+data.nextBefore,s);if(!s.aborted)setData({...data,history:[...data.history,...result.history],nextBefore:result.nextBefore});})}>Ver versiones anteriores</button>}</details>}
  </>}
 </section>;
}

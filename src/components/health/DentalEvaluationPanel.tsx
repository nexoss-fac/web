import React,{useEffect,useId,useRef,useState} from 'react';
import {dentalEvaluationFields,dentalEvaluationPath,DENTAL_EVALUATION_LIMIT,normalizeDentalEvaluation,type DentalEvaluationFields} from '../../domain/dentalEvaluation';

type Entry={revision:number;saved_at:string;author_name:string};
type Snapshot=Entry&{fields:DentalEvaluationFields};
type Response={record:Snapshot|null;history:Entry[];nextBefore:number|null};
const control='rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50';
const when=(value:string)=>new Date(value).toLocaleString('es-VE',{dateStyle:'short',timeStyle:'short',timeZone:'America/Caracas'});

export function DentalEvaluationPanel(props:{companyId:string;patientId:string;isDoctor:boolean}){
 return <DentalEvaluationScope key={props.companyId+'/'+props.patientId} {...props}/>;
}

function DentalEvaluationScope({companyId,patientId,isDoctor}:{companyId:string;patientId:string;isDoctor:boolean}){
 const title=useId();
 const scope=useRef<AbortController|null>(null);
 const [current,setCurrent]=useState<Snapshot|null>(null);
 const [previous,setPrevious]=useState<Snapshot|null>(null);
 const [draft,setDraft]=useState<DentalEvaluationFields>({});
 const [history,setHistory]=useState<Entry[]>([]);
 const [cursor,setCursor]=useState<number|null>(null);
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState(false);
 const [ready,setReady]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const endpoint=dentalEvaluationPath(patientId);
 const get=async(resource:string,signal:AbortSignal)=>{
  const r=await fetch(endpoint+resource,{headers:{'x-company-id':companyId},signal,cache:'no-store'});
  const data=await r.json().catch(()=>null);
  if(!r.ok||!data)throw new Error(data?.error||'No se pudo abrir la evaluación.');
  return data as Response;
 };
 const install=(data:Response)=>{
  setCurrent(data.record);setDraft(data.record?.fields||{});setPrevious(null);setHistory(data.history);setCursor(data.nextBefore);setReady(true);
 };
 useEffect(()=>{
  const c=new AbortController();scope.current=c;
  void get('',c.signal).then(data=>{if(!c.signal.aborted)install(data);}).catch(e=>{if(!c.signal.aborted)setError(e.message);})
    .finally(()=>{if(!c.signal.aborted)setLoading(false);});
  return()=>c.abort();
 },[endpoint,companyId]);
 const values=previous?.fields||draft;
 const dirty=dentalEvaluationFields.some(({key})=>(draft[key]||'')!==(current?.fields[key]||''));
 const review=async(revision?:number,before?:number)=>{
  const signal=scope.current?.signal;if(!signal||signal.aborted||busy)return;
  setBusy(true);setError('');setNotice('');
  try{
   const data=await get(revision?'?revision='+revision:before?'?before='+before:'',signal);
   if(signal.aborted)return;
   if(revision)setPrevious(data.record);
   else if(before){setHistory(old=>[...old,...data.history.filter(item=>!old.some(e=>e.revision===item.revision))]);setCursor(data.nextBefore);}
   else install(data);
  }catch(e){if(!signal.aborted)setError((e as Error).message);}
  finally{if(!signal.aborted)setBusy(false);}
 };
 const save=async(e:React.FormEvent)=>{
  e.preventDefault();const signal=scope.current?.signal,fields=normalizeDentalEvaluation(draft);
  if(!isDoctor||busy||!ready||!dirty||!fields||previous||!signal||signal.aborted)return;
  setBusy(true);setError('');setNotice('');
  try{
   const res=await fetch(endpoint,{method:'POST',cache:'no-store',headers:{'x-company-id':companyId,'Content-Type':'application/json'},
    body:JSON.stringify({revision:current?.revision||0,fields}),signal});
   const data=await res.json().catch(()=>null);
   if(!res.ok||!data?.record)throw new Error(data?.error||'No se pudo guardar la evaluación.');
   if(signal.aborted)return;
   const record=data.record as Snapshot;
   setCurrent(record);setDraft(record.fields);
   setHistory(old=>[record,...old.filter(item=>item.revision!==record.revision)]);
   setNotice('Evaluación guardada. Versión '+record.revision+'.');
  }catch(e){if(!signal.aborted)setError((e as Error).message);}
  finally{if(!signal.aborted)setBusy(false);}
 };
 return <section aria-labelledby={title} className="space-y-4 rounded-lg border border-slate-200 p-4">
  <div><h4 className="font-semibold" id={title}>Evaluación odontológica</h4>
  <p className="text-sm text-slate-600">Registra lo observado y los estudios que el profesional revisó. Un campo vacío no significa «sin hallazgos».</p></div>
  {loading&&<p role="status">Cargando evaluación…</p>}
  {error&&<p role="alert" className="rounded bg-rose-50 p-2 text-sm text-rose-800">{error}</p>}
  {notice&&<p role="status" className="text-sm text-teal-800">{notice}</p>}
  {!loading&&!ready&&<button type="button" onClick={()=>void review()} disabled={busy} className={control}>Volver a cargar</button>}
  {ready&&<>
   {previous?<p className="text-sm font-semibold">Versión {previous.revision}, {when(previous.saved_at)} · {previous.author_name}. Solo lectura. <button type="button" className={control} onClick={()=>setPrevious(null)}>Volver a la versión actual</button></p>
    :current?<p className="text-xs text-slate-600">Versión {current.revision} · {when(current.saved_at)} · {current.author_name}</p>:<p className="text-sm text-slate-600">No hay evaluación guardada.</p>}
   {!isDoctor&&<p className="text-xs text-slate-600">Solo el profesional con perfil clínico puede guardar cambios.</p>}
   <form onSubmit={save} className="space-y-3">
    <div className="grid gap-3 md:grid-cols-2">{dentalEvaluationFields.map(({key,label})=><label key={key} className="grid gap-1 text-sm font-medium">
     {label}<textarea value={values[key]||''} onChange={e=>setDraft(old=>({...old,[key]:e.target.value}))}
      readOnly={!isDoctor||Boolean(previous)} disabled={busy} maxLength={DENTAL_EVALUATION_LIMIT} rows={3}
      className="w-full resize-y rounded-lg border border-slate-300 px-3 py-2 font-normal"/>
    </label>)}</div>
    {!previous&&isDoctor&&<div className="flex flex-wrap items-center gap-3"><button className="rounded-lg bg-[#102b4c] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy||!dirty||!normalizeDentalEvaluation(draft)}>Guardar evaluación</button>
     {dirty&&<span className="text-xs text-amber-800">Cambios sin guardar.</span>}
     {dirty&&error&&<button type="button" className={control} disabled={busy} onClick={()=>{if(window.confirm('¿Descartar el borrador y cargar la versión guardada?'))void review();}}>Descartar y recargar</button>}</div>}
   </form>
   {!!history.length&&<details className="rounded-lg border border-slate-200 p-3">
    <summary className="text-sm font-semibold">Historial de evaluaciones</summary>
    <ul className="mt-2 space-y-1">{history.map(item=><li key={item.revision}><button type="button" className={control}
     disabled={busy||dirty} onClick={()=>void review(item.revision)}>Versión {item.revision} · {when(item.saved_at)} · {item.author_name}</button></li>)}</ul>
    {cursor!==null&&<button type="button" disabled={busy||dirty} className={control} onClick={()=>void review(undefined,cursor)}>Cargar versiones anteriores</button>}
   </details>}
  </>}
 </section>;
}

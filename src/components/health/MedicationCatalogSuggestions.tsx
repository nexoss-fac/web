import React, {useEffect,useState} from 'react';
import { catalogMedicationLabel, filterClinicalMedications, validateMedicationCatalogInput,
  type ClinicalMedication, type ClinicalMedicationInput } from '../../domain/clinicalMedicationCatalog';

const empty:ClinicalMedicationInput={name:'',activeIngredient:'',strength:'',presentation:'',reference:''};
const labels:Record<keyof ClinicalMedicationInput,string>={name:'Nombre visible (marca o genérico)',activeIngredient:'Principio activo',strength:'Concentración del producto (no dosis)',presentation:'Presentación farmacéutica',reference:'Referencia consultada y fecha'};
const field='mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm';
const button='rounded-lg border border-teal-700 px-3 py-2 text-xs font-semibold text-teal-900 disabled:opacity-50';

export function MedicationCatalogSuggestions({companyId,query,canEdit,onSelect}:{
  companyId:string;query:string;canEdit:boolean;onSelect:(label:string)=>void;
}) {
  const [items,setItems]=useState<ClinicalMedication[]>([]);
  const [state,setState]=useState<'loading'|'ready'|'failed'>('loading');
  const [candidate,setCandidate]=useState<ClinicalMedicationInput>(empty);
  const [approved,setApproved]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [selected,setSelected]=useState<ClinicalMedication|null>(null);
  const [archiveId,setArchiveId]=useState('');
  const [archiveQuery,setArchiveQuery]=useState('');
  const [revision,setRevision]=useState(0);
  const headers={'x-company-id':companyId};
  useEffect(()=>{
    const request=new AbortController();
    setState('loading');
    void fetch('/api/health/medication-catalog',{headers,cache:'no-store',signal:request.signal}).then(async res=>{
      if(!res.ok)throw new Error('Catálogo no disponible.');
      const data=await res.json();
      if(!request.signal.aborted){setItems(Array.isArray(data.items)?data.items:[]);setState('ready');}
    }).catch(()=>{if(!request.signal.aborted)setState('failed');});
    return ()=>request.abort();
  },[companyId,revision]);
  const choices=filterClinicalMedications(items,query);
  const selectedMatches=selected&&catalogMedicationLabel(selected)===query;
  const archiveChoices=filterClinicalMedications(items,archiveQuery);
  async function register() {
    if(!canEdit||saving||!approved)return;
    const item=validateMedicationCatalogInput(candidate);
    if(!item){setError('Revisa que todos los datos del medicamento estén completos.');return;}
    setSaving(true);setError('');setNotice('');
    try {
      const response=await fetch('/api/health/medication-catalog',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(item)});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||'No se pudo guardar el medicamento.');
      setCandidate(empty);setApproved(false);setRevision(x=>x+1);
      setNotice('Guardado en el catálogo. Si lo necesitas en este récipe, búscalo y selecciónalo.');
    } catch(cause){setError(cause instanceof Error?cause.message:'No se pudo guardar el medicamento.');}
    finally{setSaving(false);}
  }
  async function archive() {
    if(!canEdit||!archiveId||saving)return;
    setSaving(true);setError('');setNotice('');
    try{
      const res=await fetch('/api/health/medication-catalog/'+encodeURIComponent(archiveId)+'/archive',{method:'PATCH',headers});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error||'No se pudo retirar la entrada.');
      setArchiveId('');setArchiveQuery('');setRevision(x=>x+1);
      setNotice('Retirado de las sugerencias. Los récipes anteriores no cambian.');
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo retirar la entrada.');}
    finally{setSaving(false);}
  }
  return <section aria-label="Catálogo de medicamentos" className="mt-2 space-y-2 text-xs">
    {state==='loading'&&<p role="status">Cargando catálogo de la clínica…</p>}
    {state==='failed'&&<p className="text-rose-800">No se pudo cargar el catálogo. Puedes completar el medicamento manualmente. <button type="button" className="underline" onClick={()=>setRevision(x=>x+1)}>Reintentar</button></p>}
    {state==='ready'&&!items.length&&<p className="text-slate-600">El catálogo de la clínica todavía no tiene entradas verificadas.</p>}
    {state==='ready'&&items.length>0&&!selectedMatches&&<p className="text-slate-600">Escribe al menos dos caracteres del nombre o principio activo para buscar. Las coincidencias no son recomendaciones.</p>}
    {!selectedMatches&&choices.length>0&&state==='ready'&&<ul aria-label="Coincidencias de medicamentos" className="max-h-56 overflow-y-auto rounded-lg border border-teal-100 bg-teal-50">
      {choices.map(item=><li key={item.id}><button type="button" className="block w-full border-b border-teal-100 px-3 py-2 text-left hover:bg-teal-100" onClick={()=>{
        onSelect(catalogMedicationLabel(item));setSelected(item);
      }}><strong>{item.name}</strong><span className="block">{catalogMedicationLabel(item)}</span></button></li>)}
    </ul>}
    {selectedMatches&&<p className="text-slate-600">Referencia de esta entrada: {selected.reference}. Confirma el producto antes de emitir.</p>}
    {canEdit&&<details className="rounded-lg border border-slate-200 p-3">
      <summary className="cursor-pointer font-semibold">Administrar catálogo de la clínica</summary>
      <p className="mt-2 text-slate-600">Agrega solo datos de identificación que hayas verificado. No pegues monografías ni datos de pacientes. Esto no añade el medicamento al récipe.</p>
      {Object.entries(labels).map(([key,label])=><label key={key} className="mt-2 block">{label}
        <input className={field} value={candidate[key as keyof ClinicalMedicationInput]} onChange={e=>{const value=e.target.value;setCandidate(current=>({...current,[key]:value}));setApproved(false);}}
          onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}} maxLength={180} disabled={saving}/></label>)}
      <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={approved} onChange={e=>setApproved(e.target.checked)} disabled={saving}/> Confirmo que revisé estos datos para el catálogo de esta clínica.</label>
      <button type="button" className={button} onClick={()=>void register()} disabled={saving||!approved}>Agregar al catálogo</button>
      {items.length>0&&<div className="mt-3 space-y-2 border-t border-slate-200 pt-3">
        <label className="block">Buscar una entrada para retirar<input className={field} value={archiveQuery} onChange={e=>{setArchiveQuery(e.target.value);setArchiveId('');}} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}} maxLength={120}/></label>
        {archiveChoices.length>0&&<label className="block">Entrada a retirar<select className={field} value={archiveId} onChange={e=>setArchiveId(e.target.value)}>
          <option value="">Selecciona una entrada</option>{archiveChoices.map(item=><option key={item.id} value={item.id}>{item.name} · {catalogMedicationLabel(item)}</option>)}
        </select></label>}
        {archiveId&&<button type="button" disabled={saving} className={button} onClick={()=>{if(window.confirm('¿Retirar esta entrada del catálogo activo? No se modificarán los récipes anteriores.'))void archive();}}>Retirar de sugerencias</button>}
      </div>}
    </details>}
    {error&&<p role="alert" className="text-rose-800">{error}</p>}
    {notice&&<p role="status" className="text-teal-900">{notice}</p>}
  </section>;
}

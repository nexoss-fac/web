import React, { useEffect, useRef, useState } from 'react';
import { DENTAL_CONSENT_TYPES, dentalConsentPath, type DentalConsentType, type DentalConsentItem } from '../../domain/dentalConsent';
import { DENTAL_STUDY_MAX_BYTES } from '../../domain/dentalStudies';
import type { DoctorProfessionalProfile } from '../../domain/doctorProfessionalProfile';
import { openClinicalReportPrint } from './clinicalReportPrint';

const field = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const button = 'rounded-lg border border-teal-800 px-3 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50';
const draftLabels = {
  site: 'Pieza o zona',
  steps: 'Qué se explicó sobre el procedimiento y su finalidad',
  alternatives: 'Alternativas, incluidas las consecuencias de no proceder cuando apliquen',
  before: 'Riesgos o consideraciones explicadas antes del procedimiento',
  during: 'Riesgos explicados durante el procedimiento',
  after: 'Riesgos posteriores y cuidados explicados',
  questions: 'Preguntas y aclaraciones del caso',
} as const;
type DraftField = keyof typeof draftLabels;
const date = () => {
  const d=new Date();
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
};
type Props = {
  companyId: string; patientId: string; patientName: string; patientNumber?: string; companyName?: string; companyLogo?: string;
  isDoctor: boolean; professional: DoctorProfessionalProfile | null;
  visits: Array<{id:string; consulted_at?:string; provider_name?:string}>;
};
export function DentalConsentPanel({ companyId, patientId, patientName, patientNumber, companyName, companyLogo, isDoctor, professional, visits }: Props) {
  const [type,setType]=useState<DentalConsentType>('resin');
  const [procedure,setProcedure]=useState('');
  const [version,setVersion]=useState('');
  const [signedDate,setSignedDate]=useState(date);
  const [visit,setVisit]=useState('');
  const [draft,setDraft]=useState<Partial<Record<DraftField,string>>>({});
  const [mode,setMode]=useState<'draft'|'archive'|null>(null);
  const [file,setFile]=useState<File|null>(null);
  const [fileKey,setFileKey]=useState(0);
  const [items,setItems]=useState<DentalConsentItem[]>([]);
  const [offset,setOffset]=useState<number|null>(null);
  const [revision,setRevision]=useState(0);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [downloading,setDownloading]=useState('');
  const downloadRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>downloadRequest.current?.abort(),[]);

  const path=dentalConsentPath(patientId);
  const headers={'x-company-id':companyId};
  async function load(start: number, signal?:AbortSignal) {
    setLoading(true);
    try {
      const res=await fetch(path+(start?'?before='+start:''),{headers,cache:'no-store',signal});
      const data=await res.json();
      if (!res.ok) throw new Error(data.error||'No se pudieron cargar los documentos.');
      if (signal?.aborted) return;
      setItems(current=>start?[...new Map([...current,...data.items].map(item=>[item.id,item])).values()]:data.items);
      setOffset(data.nextOffset ?? null);
    } catch (e) { if(!signal?.aborted)setError(e instanceof Error ? e.message : 'No se pudieron cargar los documentos.'); }
    finally { if(!signal?.aborted)setLoading(false); }
  }
  useEffect(()=>{
    const abort = new AbortController();
    void load(0,abort.signal);
    return ()=>abort.abort();
  },[companyId,patientId,revision]);
  const set = (key:DraftField,value:string)=>setDraft(current=>({...current,[key]:value}));
  const title = DENTAL_CONSENT_TYPES[type];
  function preview() {
    if (!isDoctor || !professional || !procedure.trim()) return;
    const content = ['BORRADOR PARA REVISIÓN CLÍNICA. NO FIRMAR ESTE BORRADOR.',
      'Procedimiento específico: '+procedure.trim(), ...(version.trim()?['Referencia de plantilla: '+version.trim()]:[]),
      ...Object.entries(draftLabels).filter(([key])=>type!=='resin'||key!=='before')
        .map(([key,label])=>label+'\n'+(draft[key as DraftField]?.trim()||'Por completar por el profesional.')),
    ].join('\n\n');
    if (!openClinicalReportPrint({documentType:'consentDraft',companyName,companyLogo,patientName,patientId:patientNumber,
      date:date(),professional:professional.fullName,professionalTitle:professional.professionalTitle,professionalSpecialty:professional.specialty,
      professionalMpps:professional.mpps,professionalCmeb:professional.cmeb,title,content})) setError('El navegador bloqueó la vista de impresión.');
  }
  async function submit(e:React.FormEvent) {
    e.preventDefault();
    if (!professional||!isDoctor||!file||saving) return;
    setError('');setNotice('');
    if (!file.size||file.size>DENTAL_STUDY_MAX_BYTES) {setError('Selecciona un PDF de hasta 6 MB.'); return;}
    setSaving(true);
    try {
      const response=await fetch(path,{method:'POST',body:file,headers:{...headers,'content-type':'application/octet-stream',
        'x-consent-type':type,'x-consent-procedure':encodeURIComponent(procedure),'x-consent-date':signedDate,'x-consent-version':encodeURIComponent(version),
        ...(visit?{'x-consent-visit':visit}:{})}});
      const data=await response.json();
      if (!response.ok) throw new Error(data.error||'No se pudo anexar el original.');
      setFile(null);setFileKey(x=>x+1);setRevision(x=>x+1);
      setNotice('Original anexado al expediente.');
    } catch(e) {setError(e instanceof Error?e.message:'No se pudo anexar el original.');}
    finally {setSaving(false);}
  }
  async function download(item:DentalConsentItem) {
    setDownloading(item.id);setError('');
    const scope=new AbortController();
    downloadRequest.current?.abort();
    downloadRequest.current=scope;
    try {
      const r=await fetch(dentalConsentPath(patientId,item.id),{headers,cache:'no-store',signal:scope.signal});
      if(!r.ok||r.headers.get('content-type')?.split(';')[0]!=='application/pdf') throw new Error('No se pudo descargar el original.');
      if (localStorage.getItem('nexoss_active_company_id') && localStorage.getItem('nexoss_active_company_id')!==companyId) return;
      const blob=await r.blob();
      if(scope.signal.aborted || (localStorage.getItem('nexoss_active_company_id') && localStorage.getItem('nexoss_active_company_id')!==companyId)) return;
      const href=URL.createObjectURL(blob), link=document.createElement('a');
      link.href=href;link.download='consentimiento-'+item.id.slice(0,8)+'.pdf';
      document.body.append(link);link.click();link.remove();
      window.setTimeout(()=>URL.revokeObjectURL(href),1000);
    } catch(e) {if(!scope.signal.aborted)setError(e instanceof Error?e.message:'No se pudo descargar el original.');}
    finally {if(!scope.signal.aborted)setDownloading('');}
  }
  return <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <h3 className="font-semibold">Documentos y consentimientos</h3>
    <p className="text-sm text-slate-600">Consentimientos por procedimiento, separados del acta de conocimiento y del presupuesto. NEXOSS archiva el PDF que aportas: no recoge ni verifica firmas.</p>
    {isDoctor && !professional && <p className="text-sm">Completa tu perfil profesional para preparar un borrador o anexar documentos.</p>}
    {isDoctor && professional && <>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={saving} aria-pressed={mode==='draft'} onClick={()=>setMode(mode==='draft'?null:'draft')}>Preparar borrador</button>
        <button type="button" className={button} disabled={saving} aria-pressed={mode==='archive'} onClick={()=>setMode(mode==='archive'?null:'archive')}>Anexar PDF firmado</button>
      </div>
      {mode && <form onSubmit={mode==='archive'?e=>void submit(e):e=>e.preventDefault()} className="space-y-3 rounded-lg bg-slate-50 p-3">
        <label className="block text-sm">Tipo de consentimiento<select value={type} onChange={e=>{ setType(e.target.value as DentalConsentType); setDraft({}); }} className={field} disabled={saving}>
          {Object.entries(DENTAL_CONSENT_TYPES).map(([key,name])=><option key={key} value={key}>{name}</option>)}
        </select></label>
        <label className="block text-sm">Procedimiento específico<input className={field} maxLength={180} required value={procedure} onChange={e=>setProcedure(e.target.value)} disabled={saving}/></label>
        <label className="block text-sm">Versión o referencia del formato de la clínica<input value={version} onChange={e=>setVersion(e.target.value)} className={field} maxLength={60} required={mode==='archive'} disabled={saving}/></label>
        {mode==='draft' ? <>
          <p className="text-xs text-slate-600">Borrador sin guardar. La clínica debe aprobar y adaptar su formato antes de usarlo.</p>
          {Object.entries(draftLabels).filter(([key])=>type!=='resin'||key!=='before').map(([key,name])=><label key={key} className="block text-sm">{name}<textarea className={field} rows={2} maxLength={1500} value={draft[key as DraftField]||''} onChange={e=>set(key as DraftField,e.target.value)}/></label>)}
          <button type="button" className={button} disabled={!procedure.trim()} onClick={preview}>Imprimir borrador</button>
        </> : <>
          <label className="block text-sm">Fecha de firma<input type="date" value={signedDate} onChange={e=>setSignedDate(e.target.value)} className={field} required disabled={saving}/></label>
          <label className="block text-sm">Consulta vinculada (opcional)<select value={visit} onChange={e=>setVisit(e.target.value)} className={field} disabled={saving}>
            <option value="">Sin vincular</option>{visits.map(v=><option key={v.id} value={v.id}>{v.consulted_at?new Date(v.consulted_at).toLocaleDateString('es-VE'):'Consulta'} {v.provider_name||''}</option>)}
          </select></label>
          <label className="block text-sm">Original firmado en PDF (hasta 6 MB)<input key={fileKey} type="file" accept="application/pdf,.pdf" onChange={e=>setFile(e.target.files?.[0]||null)} className={field} required disabled={saving}/></label>
          <label className="flex gap-2 text-sm"><input type="checkbox" required disabled={saving} key={'confirm'+fileKey}/> Confirmo que el PDF ya está firmado y corresponde a este paciente y procedimiento.</label>
          <button className={button} disabled={saving||!file}>{saving?'Anexando…':'Anexar al expediente'}</button>
        </>}
      </form>}
    </>}
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    {notice && <p role="status" className="text-sm text-teal-900">{notice}</p>}
    <h4 className="text-sm font-semibold">Originales anexados</h4>
    {loading && <p className="text-sm">Cargando documentos…</p>}
    {!loading&&!items.length&&<p className="text-sm text-slate-600">No hay consentimientos anexados.</p>}
    {items.map(item=><div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 text-sm">
      <div><strong>{item.procedure}</strong><p>{DENTAL_CONSENT_TYPES[item.type]} · {item.signedDate} · {item.version}</p><p className="text-xs text-slate-600">Anexado por {item.author}</p></div>
      <button type="button" className={button} disabled={downloading!==''} onClick={()=>void download(item)}>Descargar original</button>
    </div>)}
    {offset!==null&&<button type="button" className={button} disabled={loading} onClick={()=>void load(offset)}>Ver anteriores</button>}
  </section>;
}

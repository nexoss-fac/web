import {useEffect,useRef,useState} from 'react';
import {QRCodeSVG} from 'qrcode.react';
type Status={mode:'clinic'|'remote';expires_at:string;consumed_at:string|null;revoked_at:string|null;attempts:number};
type Invitation={fragment:string;expiresAt:string;code?:string};
const button='rounded-lg border border-teal-700 bg-white px-3 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50';
export function DentalActaSignaturePanel({path,company,revision,currentDoctor,eligible}:{path:string;company:string;revision:number;currentDoctor:boolean;eligible:boolean}){
 const [status,setStatus]=useState<Status|null>(null),[enabled,setEnabled]=useState(false),[invitation,setInvitation]=useState<Invitation|null>(null);
 const [mode,setMode]=useState<'clinic'|'remote'>('clinic'),[confirmed,setConfirmed]=useState(false);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[preview,setPreview]=useState('');
 const requestRef=useRef<AbortController|null>(null);
 const url=path+'/signature', query='?revision='+revision;
 const live=status&&!status.consumed_at&&!status.revoked_at&&Date.parse(status.expires_at)>Date.now();
 const link=invitation?new URL('/firmar-acta#'+invitation.fragment,location.origin).href:'';
 async function request<T>(target:string,signal:AbortSignal,method='GET',body?:object):Promise<T>{
  const r=await fetch(target,{method,signal,cache:'no-store',headers:{'x-company-id':company,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  const data=await r.json();if(!r.ok)throw Error(data.error||'No se pudo completar.');
  return data as T;
 }
 function run(work:(a:AbortSignal)=>Promise<void>){
  if(requestRef.current)return;
  const c=new AbortController();requestRef.current=c;setBusy(true);setMessage('');
  void work(c.signal).catch(e=>{if(!c.signal.aborted)setMessage(e instanceof TypeError?'No se pudo conectar. Recarga el estado antes de reintentar.':e.message);})
  .finally(()=>{if(requestRef.current===c){requestRef.current=null;setBusy(false)}});
 }
 async function refresh(signal:AbortSignal){
  const r=await request<{enabled:boolean;status:Status|null}>(url+query,signal);
  if(!signal.aborted){setEnabled(r.enabled);setStatus(r.status);if(r.status?.consumed_at||r.status?.revoked_at)setInvitation(null);}
 }
 useEffect(()=>{run(refresh);return()=>{requestRef.current?.abort();requestRef.current=null;}},[url,query,company]);
 function issue(){
  if(!currentDoctor||!eligible||!confirmed||busy)return;
  run(async s=>{
   const result=await request<Invitation>(url,s,'POST',{revision,mode,contactConfirmed:true});
   if(s.aborted)return;
   setInvitation(result);setStatus({mode,expires_at:result.expiresAt,consumed_at:null,revoked_at:null,attempts:0});setConfirmed(false);
   setMessage(mode==='remote'?'Código enviado al correo del paciente. Comparte solo el enlace por separado.':'QR listo. Verifica a quién se lo muestras y entrega el código en persona.');
  });
 }
 async function copy(){
  try{await navigator.clipboard.writeText(link);setMessage('Enlace copiado. No lo publiques ni lo compartas con otra persona.');}
  catch{setMessage('Mantén presionado el campo del enlace para copiarlo.');}
 }
 if(!enabled&&!status&&!message)return null;
 return <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3">
  <div className="flex flex-wrap justify-between gap-2"><div><h5 className="font-semibold">Firma del acta</h5><p className="text-sm text-slate-600">Solo acta de conocimiento. Firma no certificada.</p></div><button type="button" className={button} disabled={busy} onClick={()=>run(refresh)}>Actualizar estado</button></div>
  {message&&<p role="status" className="text-sm text-teal-900">{message}</p>}
  {status?.consumed_at&&<div className="space-y-2">
   <p className="text-sm">Acta firmada. Esta copia conserva los datos y el texto originales.</p>
   <button type="button" className={button} disabled={busy} onClick={()=>run(async s=>{const r=await request<{html:string}>(url+'/document'+query,s);if(!s.aborted)setPreview(r.html);})}>Abrir copia firmada</button>
   {preview&&<><iframe sandbox="" referrerPolicy="no-referrer" className="h-96 w-full border" title="Acta firmada" srcDoc={preview}/><button type="button" className={button} onClick={()=>{
    const u=URL.createObjectURL(new Blob([preview],{type:'text/html;charset=utf-8'}));const a=document.createElement('a');a.href=u;a.download='acta-firmada.html';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);
   }}>Descargar copia imprimible</button></>}
  </div>}
  {enabled&&currentDoctor&&eligible&&!live&&!status?.consumed_at&&<div className="grid gap-2 text-sm">
   <label>Modalidad <select value={mode} onChange={e=>{setMode(e.target.value as typeof mode);setConfirmed(false);}} className="rounded border p-2"><option value="clinic">QR en clínica</option><option value="remote">Enlace a distancia y código por correo</option></select></label>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> {mode==='clinic'?'Verifiqué en persona la identidad de quien va a firmar.':'Confirmé con el paciente adulto que el correo registrado le pertenece. Se le enviará solo un código; no se enviará el acta.'}</label>
   <button type="button" className={button} disabled={!confirmed||busy} onClick={issue}>{mode==='clinic'?'Generar QR y código':'Generar enlace y enviar código'}</button>
  </div>}
  {live&&currentDoctor&&<div className="space-y-3">
   {link&&invitation&&<>
    {invitation.code&&<div className="flex flex-wrap gap-3"><QRCodeSVG value={link} size={160} marginSize={4} title="QR privado para firmar esta acta"/><p className="text-sm">Código para entregar al firmante en persona: <strong className="block text-xl">{invitation.code}</strong></p></div>}
    <label className="block text-sm">Enlace privado<input className="block w-full rounded border p-2" value={link} readOnly onFocus={e=>e.target.select()}/></label>
    <button type="button" className={button} onClick={()=>void copy()}>Copiar enlace</button>
   </>}
   <p className="text-sm">Vence: {new Date(status.expires_at).toLocaleString('es-VE',{timeZone:'America/Caracas'})}. Válido para una sola firma.</p>
   <button type="button" className={button} disabled={busy} onClick={()=>run(async s=>{await request(url+query,s,'DELETE');if(!s.aborted){setInvitation(null);await refresh(s);setMessage('Enlace anulado.');}})}>Anular enlace</button>
  </div>}
 </div>
}

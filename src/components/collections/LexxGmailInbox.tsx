import {useEffect,useRef,useState} from 'react';
import {Mail,Paperclip} from 'lucide-react';

export const GMAIL_RETURN_PATH='/lexx/gmail/return';
const STORAGE='nexoss.lexx.gmail.consent';
const ROOT='/api/lexx/gmail';
type Status={available:boolean;connected?:boolean;mayManage?:boolean;mailbox?:string;label?:string};
type MailFile={id:string;name:string;mime:string;size:number};
type MailHit={id:string;from:string;subject:string;date:string;files:MailFile[]};
export type GmailCallback={state:string;code:string;denied:boolean};
export function takeGmailCallback(companyId:string):GmailCallback|null{
  if(location.pathname!==GMAIL_RETURN_PATH)return null;
  let expected:{companyId?:string;state?:string}|null=null;
  try{expected=JSON.parse(sessionStorage.getItem(STORAGE)||'null');}catch{/* Ignore malformed state. */}
  if(expected?.companyId!==companyId)return null;
  const q=new URLSearchParams(location.search);
  const state=q.get('state')||'',code=q.get('code')||'';
  sessionStorage.removeItem(STORAGE);history.replaceState(null,'','/');
  return {state,code,denied:!state||state!==expected.state||!code||q.has('error')};
}
export function LexxGmailInbox({companyId,callback,onAttach}:{companyId:string;callback?:GmailCallback|null;onAttach?:(file:File)=>void}){
  const [status,setStatus]=useState<Status|null>(null),[query,setQuery]=useState(''),[mail,setMail]=useState<MailHit[]>([]);
  const [searched,setSearched]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [notice,setNotice]=useState(''),[reviewed,setReviewed]=useState(false);
  const active=useRef<AbortController|null>(null),didComplete=useRef(false);
  const request=async(path:string,signal:AbortSignal,body?:unknown,method=body?'POST':'GET')=>{
    const r=await fetch(ROOT+path,{method,signal,cache:'no-store',headers:{'X-Company-Id':companyId,
      ...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    if(!r.ok){const data=await r.json().catch(()=>({}));throw Error(data.error||'No se pudo acceder al buzón.');}
    return r;
  };
  const errorOf=(e:unknown)=>e instanceof Error?e.message:'No se pudo completar la consulta.';
  const refresh=async(signal:AbortSignal)=>{
    const data=await (await request('/status',signal)).json() as Status;
    if(!signal.aborted)setStatus(data);
  };
  useEffect(()=>{
    const c=new AbortController();void refresh(c.signal).catch(e=>{if(!c.signal.aborted&&callback)setError(errorOf(e));});
    return ()=>{c.abort();active.current?.abort();};
  },[companyId]);
  const run=async(op:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
    try{await op(c.signal);}catch(e){if(!c.signal.aborted)setError(errorOf(e));}
    finally{active.current=null;if(!c.signal.aborted)setBusy(false);}
  };
  useEffect(()=>{
    if(!callback||didComplete.current)return;
    didComplete.current=true;
    if(callback.denied){setError('No se autorizó el buzón. No se conectó ninguna cuenta.');return;}
    void run(async(signal)=>{
      await request('/complete',signal,{state:callback.state,code:callback.code});
      await refresh(signal);
      if(!signal.aborted)setNotice('Buzón conectado en modo de solo lectura.');
    });
  },[callback]);
  if(!status?.available&&!callback)return null;
  const act=(fn:()=>Promise<void>)=>void fn();
  return <section className="space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm">
    <h3 className="flex items-center gap-2 font-semibold"><Mail size={17}/>Correo de cobranza</h3>
    {status?.available&&<p className="break-all">{status.mailbox} · Etiqueta «{status.label}».</p>}
    {status?.available&&!status.connected&&status.mayManage&&<>
      <label className="flex items-start gap-2"><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>
        Confirmo que este buzón es exclusivo de cobranza. Google pedirá permiso de lectura; Lexx solo busca en esa etiqueta.</label>
      <button type="button" className="rounded border bg-white px-2 py-1 disabled:opacity-40" disabled={!reviewed||busy} onClick={()=>act(()=>run(async(signal)=>{
        const data=await (await request('/authorize',signal,{reviewed:true})).json();
        const target=new URL(data.url);if(target.origin!=='https://accounts.google.com')throw Error('La autorización no es de Google.');
        sessionStorage.setItem(STORAGE,JSON.stringify({companyId,state:data.state}));
        location.assign(target.href);
      }))}>Autorizar buzón en Google</button>
    </>}
    {status?.available&&!status.connected&&!status.mayManage&&<p>El propietario de la empresa debe autorizar este buzón.</p>}
    {status?.connected&&<>
      <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();act(()=>run(async(signal)=>{
        setSearched(false);setMail([]);
        const data=await (await request('/search',signal,{query:query.trim()})).json();
        if(!signal.aborted){setMail(data.messages||[]);setSearched(true);}
      }));}}>
        <label className="grow">Factura, referencia o cliente
          <input required minLength={3} maxLength={90} disabled={busy} className="block w-full rounded border p-2" value={query} onChange={e=>setQuery(e.target.value)}/>
        </label>
        <button type="submit" className="rounded border bg-white px-2 py-2" disabled={busy||query.trim().length<3}>Buscar en correo</button>
      </form>
      {searched&&!mail.length&&<p>No encontré comprobantes en «Cobranza Lexx» en los últimos 180 días.</p>}
      {mail.map(m=><article key={m.id} className="space-y-1 break-words rounded border bg-white p-2">
        <p><strong>{m.subject||'Sin asunto'}</strong></p><p>{m.from}{m.date?' · '+new Date(m.date).toLocaleDateString('es-VE',{timeZone:'America/Caracas'}):''}</p>
        {m.files.map(f=><button type="button" disabled={busy} className="flex items-center gap-1 text-left text-indigo-800 underline" key={f.id}
          onClick={()=>act(()=>run(async(signal)=>{
            const r=await request('/attachment',signal,{messageId:m.id,attachmentId:f.id});
            const blob=await r.blob();if(signal.aborted)return;
            const ext=f.mime==='application/pdf'?'pdf':f.mime==='image/png'?'png':'jpg';
            const name=/\.(pdf|jpg|jpeg|png)$/i.test(f.name)?f.name:'comprobante.'+ext;
            if(onAttach){onAttach(new File([blob],name,{type:f.mime}));setNotice('Adjunto seleccionado. Indica la factura y verifica los datos antes de aplicar.');}
            else {
              const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),30_000);
            }
          }))}><Paperclip size={14}/>{onAttach?'Adjuntar ':'Descargar '}{f.name}</button>)}
      </article>)}
      {status.mayManage&&<details><summary className="cursor-pointer">Administrar acceso</summary>
        <p>Lexx dejará de leer este buzón. Los comprobantes ya guardados en las facturas se conservan.</p>
        <button type="button" className="mt-1 rounded border bg-white px-2 py-1" disabled={busy} onClick={()=>act(()=>run(async(signal)=>{
          const data=await (await request('/connection',signal,undefined,'DELETE')).json();
          setMail([]);setSearched(false);await refresh(signal);
          if(!signal.aborted)setNotice(data.providerRevoked?'Buzón desconectado.':'Acceso retirado en NEXOSS. Revisa los permisos de Google para retirarlo allí también.');
        }))}>Desconectar buzón</button>
      </details>}
    </>}
    {busy&&<p role="status">Consultando…</p>}{error&&<p role="alert" className="text-rose-800">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}

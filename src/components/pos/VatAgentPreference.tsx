import {useEffect,useRef,useState} from 'react';

type Status='agent'|'not_agent'|'unconfirmed';
const endpoint='/api/pos/vat-agent';

export function VatAgentPreference({companyId,customerRif}:{companyId:string;customerRif:string}) {
  const rif=customerRif.trim().toUpperCase().replace(/[\s.-]/g,'');
  if(!companyId||!/^[VEJGPC]\d{9}$/.test(rif)) return null;
  // A change of RIF or company replaces the editor and all uncommitted choices.
  return <Editor key={companyId+':'+rif} companyId={companyId} rif={rif} />;
}

function Editor({companyId,rif}:{companyId:string;rif:string}) {
  const [enabled,setEnabled]=useState(false);
  const [current,setCurrent]=useState<Status>('unconfirmed');
  const [saved,setSaved]=useState<Status>('unconfirmed');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const alive=useRef(false);
  const url=endpoint+'?rif='+encodeURIComponent(rif);
  useEffect(()=>{
    alive.current=true;
    const c=new AbortController();
    const timer=setTimeout(()=>void fetch(url,{headers:{'X-Company-Id':companyId},cache:'no-store',signal:c.signal})
      .then(async r=>{
        if(!r.ok||c.signal.aborted) return;
        const v=await r.json();if(c.signal.aborted||v.enabled!==true) return;
        setEnabled(true);setSaved(v.status);setCurrent(v.status);
      }).catch(()=>undefined),300);
    return ()=>{alive.current=false;clearTimeout(timer);c.abort();};
  },[companyId,url]);
  if(!enabled) return null;
  const save=async()=>{
    setBusy(true);setNotice('');
    try{
      const r=await fetch(url,{method:'PUT',headers:{'Content-Type':'application/json','X-Company-Id':companyId},body:JSON.stringify({status:current})});
      const result=await r.json();
      if(!r.ok||result.enabled!==true) throw new Error();
      if(alive.current){setSaved(result.status);setNotice('Condición guardada para este RIF.');}
    }catch{if(alive.current)setNotice('No se guardó la condición del cliente. Puedes intentar de nuevo.');}
    finally{if(alive.current)setBusy(false);}
  };
  return <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
    <label className="block font-semibold text-slate-800">¿Este cliente actúa como agente de retención de IVA?
      <select value={current} disabled={busy} onChange={event=>{setCurrent(event.currentTarget.value as Status);setNotice('');}}
        className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-2 py-2">
        <option value="unconfirmed">Por confirmar</option><option value="agent">Sí, confirmado</option><option value="not_agent">No</option>
      </select>
    </label>
    <p className="text-xs text-slate-600">Se guarda para este RIF. No modifica la factura ni descuenta la retención.</p>
    {current!==saved&&<button type="button" disabled={busy} onClick={()=>void save()} className="rounded border border-indigo-200 bg-white px-3 py-1.5 font-semibold text-indigo-800">{busy?'Guardando…':'Guardar en ficha del cliente'}</button>}
    {notice&&<p role="status" className="text-xs text-slate-700">{notice}</p>}
  </div>;
}

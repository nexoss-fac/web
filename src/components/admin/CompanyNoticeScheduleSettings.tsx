import React,{ useEffect, useState } from 'react';
import { type NoticeSchedule, scheduleOptions } from '../../domain/companyNoticeSchedules';

const names = {cash_close:'Cierre de caja',collections_overdue:'Facturas vencidas',payment_confirmed:'Pago o abono confirmado',birthdays:'Cumpleaños',sales_summary:'Resumen de ventas'};
const cadenceNames={event:'Al registrarse',daily:'Diario',weekly:'Cada lunes',monthly:'Día 1 del mes'};
const path='/api/company/notice-schedules';
export function CompanyNoticeScheduleSettings() {
  const [rows,setRows]=useState<NoticeSchedule[]>([]);
  const [cashControl,setCashControl]=useState<'live'|'preview'|null>(null);
  const [error,setError]=useState('');
  const [result,setResult]=useState('');
  const [busy,setBusy]=useState<string|null>(null);
  useEffect(()=>{const abort=new AbortController();void fetch(path,{signal:abort.signal}).then(async(r)=>{
    if(!r.ok) throw Error(); const json=await r.json(); if(!Array.isArray(json.schedules)) throw Error();
    setRows(json.schedules);
    setCashControl(json.cashControl==='live'||json.cashControl==='preview'?json.cashControl:null);
  }).catch(()=>{if(!abort.signal.aborted)setError('No se pudo cargar la programación.');});return ()=>abort.abort();},[]);
  const edit=(kind:NoticeSchedule['kind'],diff:Partial<NoticeSchedule>)=>setRows(old=>old.map(x=>x.kind===kind?{...x,...diff}:x));
  async function save(item:NoticeSchedule){
    setBusy(item.kind);setError('');setResult('');
    try{
      const res=await fetch(path,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(item)});
      if(!res.ok)throw Error();
      const saved=await res.json();
      const connected=item.kind==='cash_close' && saved.cashControl==='live';
      setResult(`${names[item.kind]}: ${connected ? (item.enabled?'envío habilitado':'envío pausado') : 'preferencia guardada sin activar correos'}.`);
    }catch{setError('No se guardó la preferencia. Revisa el horario e intenta de nuevo.');}
    finally{setBusy(null);}
  }
  return <div className="space-y-4 border-t border-slate-200 pt-4">
    <div><h4 className="font-semibold text-slate-900">Programar avisos por correo</h4><p className="text-sm text-slate-600">Solo para esta empresa y en hora de Venezuela. Cada tarjeta indica si el envío está conectado o si solo guarda una preferencia.</p></div>
    {error&&<p role="alert" className="text-sm text-rose-700">{error}</p>}
    {result&&<p role="status" className="text-sm text-emerald-700">{result}</p>}
    <div className="grid gap-3 lg:grid-cols-2">
    {rows.map(row=>{const control=row.kind==='cash_close'?cashControl:null;return <fieldset key={row.kind} className="space-y-2 rounded-xl border border-slate-200 p-3" disabled={busy!==null}>
      <legend className="px-1 font-semibold text-slate-900">{names[row.kind]}</legend>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={row.enabled} onChange={e=>edit(row.kind,{enabled:e.target.checked})}/> {control ? 'Permitir envío programado' : 'Marcar preferencia para activación'}</label>
      <p className="text-xs text-slate-600">{control==='live' ? 'Conectado: 8:00 p. m., solo al propietario.' : control==='preview' ? 'En prueba: no envía correos todavía.' : 'Preferencia sin envío conectado.'}</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-sm">Frecuencia<select className="block w-full rounded-md border p-1" value={row.cadence} onChange={e=>edit(row.kind,{cadence:e.target.value as NoticeSchedule['cadence']})}>{scheduleOptions(row.kind).map(x=><option key={x} value={x}>{cadenceNames[x]}</option>)}</select></label>
        {row.cadence!=='event'&&<label className="text-sm">Hora<input className="block w-full rounded-md border p-1" type="time" disabled={!!control} value={row.time??''} onChange={e=>edit(row.kind,{time:e.target.value})}/></label>}
      </div>
      <label className="block text-sm">Destinatarios<select className="block w-full rounded-md border p-1" disabled={!!control} value={row.audience} onChange={e=>edit(row.kind,{audience:e.target.value as NoticeSchedule['audience']})}><option value="owner">Solo el propietario</option><option value="admin">Administración</option><option value="admin_and_cash">Administración y Caja (según permisos)</option></select></label>
      <button type="button" className="rounded-lg bg-slate-900 px-3 py-2 text-sm text-white" onClick={()=>void save(row)}>{busy===row.kind?'Guardando…':'Guardar preferencia'}</button>
    </fieldset>})}
    </div>
  </div>;
}

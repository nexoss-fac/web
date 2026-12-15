import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';

const options = {
  backroom: [['no_confirmado','No se pudo confirmar'],['si','Hay en depósito'],['no','No hay en depósito']],
  display: [['si','Sí'],['no','No'],['no_aplica','No aplica']],
  promo: [['no_confirmado','No confirmado'],['si','En promoción'],['no','Precio regular']],
  issue: [['ninguna','Sin incidencias'],['agotado','Agotado en anaquel'],['bajo','Pocas unidades'],['sin_precio','Sin precio visible'],['vence_pronto','Próximo a vencer'],['exhibicion','Problema de exhibición'],['no_listado','No listado']],
  action: [['ninguna','Sin seguimiento'],['reponer_anaquel','Reponer desde depósito'],['coordinar_pedido','Coordinar reposición con Fitgurt'],['revisar_precio','Revisar precio o etiqueta'],['nueva_visita','Agendar revisión']],
} as const;

type Review = {productId:string;units:number;price:number|null;currency:string|null;backroom:string;display:string;promo:string;issue:string;action:string;followUpDate:string|null;photo:string|null};
type Product={id:string;nombre:string};
type Branch={id:string;contact_id:string;name:string;address:string};
type Client={id:string;nombre:string;direccion:string|null};
type VisitRow={id:string;branch_name:string;opened_at:string;closed_at:string|null;reviews_count:number};
type View={branches:Branch[];products:Product[];visits:VisitRow[];canAttach:boolean;canAddBranch:boolean};
type Visit={id:string;branch_name:string;opened_at:string;closed_at:string|null;reviews:Record<string,Review>;editable:boolean};
const API='/api/shelf-visits';
const css={card:'rounded-2xl border border-violet-100 bg-white p-4 shadow-sm',btn:'min-h-11 rounded-xl border border-violet-200 px-4 font-semibold text-violet-900 hover:bg-violet-50 disabled:opacity-50',primary:'min-h-11 rounded-xl bg-orange-300 px-4 font-bold text-orange-950 hover:bg-orange-400 disabled:opacity-50',field:'w-full rounded-xl border border-violet-200 bg-white p-2.5 text-base',label:'block space-y-1 font-semibold'};
const dateFmt=new Intl.DateTimeFormat('es-VE',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Caracas'});

const followUpFmt=new Intl.DateTimeFormat('es-VE',{dateStyle:'medium',timeZone:'UTC'});
const labelOf=(key:keyof typeof options,value:string)=>options[key].find(([id])=>id===value)?.[1]??'No registrado';
const subtitle='text-sm text-slate-600';

export function ShelfReviewSummary({review, productName}:{review:Review;productName:string}){
  const price = review.price!=null && review.currency
    ? new Intl.NumberFormat('es-VE',{style:'currency',currency:review.currency,currencyDisplay:'code'}).format(review.price)
    : 'Sin precio registrado';
  const facts=[['Unidades en anaquel',review.units],['Precio visible',price],
    ['Exhibición',labelOf('display',review.display)],['Promoción',labelOf('promo',review.promo)],
    ...(review.units===0?[['Depósito',labelOf('backroom',review.backroom)]]:[]),
    ['Incidencia',labelOf('issue',review.issue)],['Próximo paso',labelOf('action',review.action)],
    ...(review.followUpDate?[['Fecha de seguimiento',followUpFmt.format(new Date(review.followUpDate+'T00:00:00Z'))]]:[])];
  return <>
    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
      {facts.map(([label,value])=><div key={label}><dt className={subtitle}>{label}</dt><dd className="font-semibold">{value}</dd></div>)}
    </dl>
    {review.photo&&<details className="rounded-xl border border-violet-100 p-2" open>
      <summary className="cursor-pointer text-sm font-semibold">Foto de anaquel guardada</summary>
      <img src={review.photo} className="mt-2 max-h-72 w-full rounded-lg object-contain" alt={'Foto de anaquel de '+productName}/>
    </details>}
  </>;
}

async function sizedPhoto(file:File) {
  if (file.size>15_000_000) throw Error('La foto supera 15 MB.');
  const source=URL.createObjectURL(file);
  try{
    const pic=new Image();pic.src=source;await pic.decode();
    const scale=Math.min(1,1100/Math.max(pic.naturalWidth,pic.naturalHeight));
    const c=document.createElement('canvas'); c.width=Math.max(1,Math.round(pic.naturalWidth*scale));c.height=Math.max(1,Math.round(pic.naturalHeight*scale));
    const ctx=c.getContext('2d');if(!ctx)throw Error('No se pudo preparar la foto.');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(pic,0,0,c.width,c.height);
    for(const quality of [0.8,0.65,0.45]){const image=c.toDataURL('image/jpeg',quality);if(image.length<=410000)return image;}
    throw Error('Prueba con una foto más pequeña.');
  }finally{URL.revokeObjectURL(source);}
}

export function FitgurtShelfVisits({companyId}:{companyId:string}){
  const [info,setInfo]=useState<View|null>(null),[visit,setVisit]=useState<Visit|null>(null),[product,setProduct]=useState<Product|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [units,setUnits]=useState(''),[action,setAction]=useState('ninguna'),[photo,setPhoto]=useState<string|null>(null);
  const nextId=useRef<{id:string;branchId:string}|null>(null);
  const [branchId,setBranchId]=useState(''),[adding,setAdding]=useState(false);
  const [query,setQuery]=useState(''),[clients,setClients]=useState<Client[]>([]);
  const [client,setClient]=useState<Client|null>(null),[branchName,setBranchName]=useState(''),[address,setAddress]=useState('');
  const [searchError,setSearchError]=useState(''),[searching,setSearching]=useState(false);
  const [discardConfirm,setDiscardConfirm]=useState(false);
  const selected=info?.branches.find(b=>b.id===branchId);
  async function request(path:string, init:RequestInit={}){
    const r=await fetch(API+path,{...init,headers:{'X-Company-Id':companyId,'Content-Type':'application/json'}});
    const body=await r.json().catch(()=>({}));
    if(!r.ok)throw Error(body.error || 'No se pudo conectar.');
    return body;
  }
  async function load(){setInfo(await request(''));}
  useEffect(()=>{void load().catch(e=>setError(e.message));},[companyId]);
  useEffect(()=>{
    if(!adding||client||query.trim().length<2){setSearching(false);setClients([]);setSearchError('');return;}
    const controller=new AbortController();
    setSearching(true);setClients([]);setSearchError('');
    const timer=setTimeout(()=>{
      void request('/clients?q='+encodeURIComponent(query.trim()),{signal:controller.signal})
        .then(result=>{if(!controller.signal.aborted)setClients(result.clients);})
        .catch(e=>{if(!controller.signal.aborted)setSearchError(e.message);})
        .finally(()=>{if(!controller.signal.aborted)setSearching(false);});
    },250);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[adding,client,query,companyId]);
  async function run(op:()=>Promise<void>){setError('');setNotice('');setBusy(true);try{await op();}catch(e){setError(e instanceof Error?e.message:'No se pudo completar.');}finally{setBusy(false);}}
  async function open(id:string){setVisit(await request('/'+id));setProduct(null);setDiscardConfirm(false);}
  async function begin(){
    if(!selected)return;
    if(nextId.current?.branchId!==selected.id)nextId.current={id:crypto.randomUUID(),branchId:selected.id};
    const draft=nextId.current;
    await request('',{method:'POST',body:JSON.stringify(draft)});await open(draft.id);nextId.current=null;await load();
  }
  function addBranch(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!client||busy)return;
    void run(async()=>{
      const saved=await request('/branches',{method:'POST',body:JSON.stringify({contactId:client.id,name:branchName,address})});
      await load();setBranchId(saved.id);setAdding(false);setClient(null);setQuery('');setBranchName('');setAddress('');
      setNotice('Sucursal seleccionada. Ya puedes abrir la visita.');
    });
  }
  function selectPhoto(input:HTMLInputElement){
    const file=input.files?.[0];input.value='';
    if(file)void run(async()=>setPhoto(await sizedPhoto(file)));
  }
  function discard(){
    if(!visit||!visit.editable||visit.closed_at||!discardConfirm||busy)return;
    void run(async()=>{
      await request('/'+visit.id,{method:'DELETE'});
      setVisit(null);setProduct(null);setDiscardConfirm(false);await load();setNotice('Borrador descartado.');
    });
  }
  function edit(p:Product){const old=visit?.reviews[p.id];setProduct(p);setUnits(old?String(old.units):'');setAction(old?.action||'ninguna');setPhoto(old?.photo||null);}
  const old=product&&visit?.reviews[product.id];const done=Object.keys(visit?.reviews||{}).length;
  const readonly=Boolean(visit?.closed_at||!visit?.editable);
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!product||!visit||readonly||busy)return;
    const f=new FormData(e.currentTarget);const price=f.get('price');
    void run(async()=>{
      await request('/'+visit.id+'/review',{method:'PUT',body:JSON.stringify({productId:product.id,units:Number(units),price:price?Number(price):null,currency:f.get('currency'),backroom:f.get('backroom')||'no_confirmado',display:f.get('display'),promo:f.get('promo'),issue:f.get('issue'),action,followUpDate:f.get('followUpDate')||null,photo})});
      await open(visit.id);await load();setNotice('Revisión guardada.');
    });
  }
  const pick=(field:keyof typeof options, initial:string)=>{
    return <select name={field} className={css.field} defaultValue={initial}>{options[field].map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>;
  };
  return <div className="mx-auto max-w-3xl space-y-4">
    <header className="rounded-2xl bg-violet-950 p-5 text-white"><p className="font-semibold text-violet-200">FITGURT</p><h1 className="text-3xl font-black">Visitas de anaquel</h1><p className="mt-2">Registra hallazgos y próximas acciones. No mueve inventario ni registra ventas o cobros.</p></header>
    {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 font-semibold text-red-800">{error}</p>}
    {notice&&<p role="status" className="rounded-xl bg-green-50 p-3 font-semibold text-green-800">{notice}</p>}
    {!info&&!error&&<p aria-live="polite">Cargando sucursales…</p>}
    {info&&!visit&&<><section className={css.card+' space-y-3'}><h2 className="text-xl font-bold">Nueva visita</h2>
      <label className={css.label}>Supermercado o sucursal<select className={css.field} value={branchId} disabled={busy||adding} onChange={e=>setBranchId(e.target.value)}>
        <option value="">Elige una sucursal</option>{info.branches.map(b=><option key={b.id} value={b.id}>{b.name} · {b.address}</option>)}
      </select></label>
      {selected&&!adding&&<p>{selected.address} · {info.products.length} presentaciones</p>}
      {!adding&&<div className="flex flex-wrap gap-2"><button disabled={busy||!selected} className={css.primary} onClick={()=>void run(begin)}>Abrir nueva visita</button>
        {info.canAddBranch&&<button disabled={busy} className={css.btn} onClick={()=>setAdding(true)}>Agregar sucursal</button>}</div>}
      {adding&&<form onSubmit={addBranch} className="space-y-3">
        {!client?<><label className={css.label}>Busca al cliente de Fitgurt<input className={css.field} value={query} onChange={e=>setQuery(e.target.value)} maxLength={100} placeholder="Ej.: Market VIP"/></label>
          {searchError&&<p role="alert">{searchError}</p>}{searching&&<p role="status">Buscando clientes…</p>}
          {!searching&&!searchError&&query.trim().length>=2&&!clients.length&&<p>No encontramos ese cliente. Si es nuevo, regístralo primero en Clientes.</p>}
          {clients.map(c=><button key={c.id} type="button" className={css.btn+' block w-full text-left'} onClick={()=>{setClient(c);setBranchName(c.nombre.slice(0,120));setAddress((c.direccion||'').slice(0,240));}}>{c.nombre}{c.direccion?' · '+c.direccion:''}</button>)}</>:
          <><p>Cliente: <strong>{client.nombre}</strong> <button type="button" disabled={busy} className={css.btn} onClick={()=>setClient(null)}>Cambiar cliente</button></p>
          <label className={css.label}>Nombre de la sucursal<input className={css.field} value={branchName} onChange={e=>setBranchName(e.target.value)} maxLength={120} required disabled={busy}/></label>
          <label className={css.label}>Dirección<input className={css.field} value={address} onChange={e=>setAddress(e.target.value)} maxLength={240} required disabled={busy}/></label></>}
        <div className="flex flex-wrap gap-2"><button type="submit" className={css.primary} disabled={!client||busy}>Guardar sucursal</button>
          <button type="button" disabled={busy} className={css.btn} onClick={()=>{setAdding(false);setClient(null);setQuery('');}}>Cancelar</button></div>
      </form>}
    </section>
      <section className={css.card}><h2 className="mb-3 text-xl font-bold">Historial de visitas</h2>{!info.visits.length&&<p>No hay visitas registradas.</p>}
      {info.visits.map(v=><button key={v.id} disabled={busy} className={css.btn+' mb-2 w-full text-left'} onClick={()=>void run(()=>open(v.id))}>{v.branch_name} · {dateFmt.format(new Date(v.opened_at))} · {v.closed_at?'Cerrada':'Borrador'} · {v.reviews_count}/{info.products.length}</button>)}</section></>}
    {info&&visit&&!product&&<section className={css.card+' space-y-3'}><button className={css.btn} onClick={()=>setVisit(null)}>Volver al historial</button><h2 className="text-xl font-bold">{visit.branch_name}</h2>
      <p className={subtitle}>{dateFmt.format(new Date(visit.opened_at))} · {visit.closed_at?'Cerrada':'Borrador'}</p>
      <p>{visit.closed_at?'Visita cerrada':done+' de '+info.products.length+' revisados'}</p>
      <progress className="w-full accent-violet-700" value={done} max={info.products.length} aria-label="Productos revisados"/>
      {info.products.map(p=>{
        const review=visit.reviews[p.id];
        return <article key={p.id} className="space-y-3 rounded-xl border border-violet-100 p-3">
          <h3 className="font-bold">{p.nombre}</h3>
          {review?<ShelfReviewSummary review={review} productName={p.nombre}/>:<p className={subtitle}>Por revisar</p>}
          {!readonly&&<button type="button" className={css.btn} disabled={busy||discardConfirm} onClick={()=>edit(p)}>{review?'Editar revisión':'Registrar revisión'}</button>}
        </article>;
      })}
      {!readonly&&<button className={css.primary} disabled={busy||discardConfirm||done!==info.products.length} onClick={()=>void run(async()=>{await request('/'+visit.id+'/close',{method:'POST'});await open(visit.id);await load();setNotice('Visita cerrada.');})}>Cerrar visita</button>}
      {!readonly&&(discardConfirm?
        <div className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-3">
          <p role="status">¿Descartar esta visita en borrador de {visit.branch_name}? Se quitará del historial y no se tocarán las visitas cerradas.</p>
          <div className="flex flex-wrap gap-2"><button type="button" disabled={busy} className={css.btn} onClick={()=>setDiscardConfirm(false)}>Conservar borrador</button>
            <button type="button" disabled={busy} className="min-h-11 rounded-xl bg-red-700 px-4 font-semibold text-white disabled:opacity-50" onClick={discard}>Sí, descartar borrador</button></div>
        </div>:<button type="button" disabled={busy} className={css.btn+' text-red-800'} onClick={()=>setDiscardConfirm(true)}>Descartar borrador</button>)}
    </section>}
    {info&&visit&&product&&<section className={css.card}><button className={css.btn} disabled={busy} onClick={()=>setProduct(null)}>Volver a la visita</button><h2 className="my-3 text-xl font-bold">{product.nombre}</h2>
      <form onSubmit={submit} key={product.id}><fieldset disabled={busy||readonly} className="space-y-4">
        <label className={css.label}>Unidades visibles en anaquel<input className={css.field} type="number" inputMode="numeric" min={0} max={99999} value={units} onChange={e=>setUnits(e.target.value)} required/></label>
        {units==='0'&&<label className={css.label}>¿Hay producto en depósito?{pick('backroom',old?.backroom||'no_confirmado')}</label>}
        <label className={css.label}>¿Está bien exhibido?{pick('display',old?.display||'no_aplica')}</label>
        <div className="grid grid-cols-[1fr_110px] gap-2"><label className={css.label}>Precio visible<input name="price" className={css.field} type="number" min="0.01" max="9999999" step="0.01" inputMode="decimal" placeholder="Si no hay, déjalo vacío" defaultValue={old?.price??''}/></label><label className={css.label}>Moneda<select name="currency" className={css.field} defaultValue={old?.currency||'VES'}><option value="VES">Bs</option><option value="USD">USD</option></select></label></div>
        <label className={css.label}>Promoción{pick('promo',old?.promo||'no_confirmado')}</label>
        <label className={css.label}>Incidencia{pick('issue',old?.issue||'ninguna')}</label>
        <label className={css.label}>Próximo paso<select className={css.field} value={action} onChange={e=>setAction(e.target.value)}>{options.action.map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
        {action!=='ninguna'&&<label className={css.label}>Fecha de seguimiento<input name="followUpDate" type="date" className={css.field} defaultValue={old?.followUpDate||''} required/></label>}
        {info.canAttach&&!readonly&&<div className="space-y-1"><p className="font-semibold">Evidencia fotográfica</p>
          <div className="flex flex-wrap gap-2">{([['Tomar foto','environment'],['Elegir archivo',undefined]] as const).map(([label,capture])=>
            <label key={label} className={css.btn+' relative inline-flex cursor-pointer items-center focus-within:ring-2 focus-within:ring-violet-700'}>
              {label}<input aria-label={label} type="file" accept="image/*" capture={capture} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" onChange={e=>selectPhoto(e.currentTarget)}/>
            </label>)}</div><p className="text-sm text-slate-600">Puedes usar una imagen de tu galería o de tus archivos.</p>
        </div>}
        {photo&&<><img src={photo} className="max-h-56 rounded-xl" alt="Foto guardada de anaquel"/>{!readonly&&<button type="button" className={css.btn} onClick={()=>setPhoto(null)}>Quitar foto</button>}</>}
        {!readonly&&<button type="submit" className={css.primary}>Guardar revisión</button>}
      </fieldset></form></section>}
  </div>;
}

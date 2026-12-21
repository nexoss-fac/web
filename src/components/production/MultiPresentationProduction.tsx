import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../../context/StoreContext';
import { productionLotCodes } from '../../domain/productionLotCode';

type Line = { id: string; quantity: number };
type SavedLine = Line & { name: string };
type Recipe = {id:string; name:string; data:{materials:Line[]; outputs:Line[]}};
type PresentationCost = { id: string; unitCostUsd: number };
type Batch = {id:string; batch_code:string; produced_on:string; expires_on:string|null; released_at:string|null; release_reference:string|null;
  data:{recipe:string; materials:SavedLine[]; outputs:SavedLine[]; materialCostUsd:number; presentationCosts?:PresentationCost[]; notes:string; rectifications?:{id:string; at:string; request:{reason:string}}[]}};
const base = '/api/production/multi-presentation';
const field = 'rounded-lg border border-slate-300 px-3 py-2 text-sm w-full';
const action = 'rounded-lg bg-indigo-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50';
const empty = () => ({id:'',quantity:1});
const batchUsd = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const unitUsd = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

async function request(companyId:string,path='',body?:unknown) {
  const headers={'X-Company-Id':companyId,'Content-Type':'application/json'};
  const response = await fetch(base+path, body===undefined ? {headers} : {
    method:'POST',headers,body:JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error||'No se pudo confirmar la operación.');
  return result;
}

export function MultiPresentationProduction({companyId,canRelease}:{companyId:string;canRelease:boolean}) {
  const { products } = useStore();
  const [recipes,setRecipes]=useState<Recipe[]>([]);
  const [batches,setBatches]=useState<Batch[]>([]);
  const [name,setName]=useState('');
  const [materials,setMaterials]=useState<Line[]>([empty()]);
  const [outputs,setOutputs]=useState<Line[]>([empty(),empty()]);
  const [recipe,setRecipe]=useState<Recipe|null>(null);
  const [used,setUsed]=useState<Line[]>([]);
  const [packed,setPacked]=useState<Line[]>([]);
  const [code,setCode]=useState('');
  const [producedOn,setProducedOn]=useState(new Date(Date.now()-14400000).toISOString().slice(0,10));
  const [expiresOn,setExpiresOn]=useState('');
  const [notes,setNotes]=useState('');
  const [approval,setApproval]=useState<{id:string;reference:string;technicalApproval:boolean;expiresOn:string}|null>(null);
  const [rectify,setRectify]=useState<{id:string; quantities:Record<string,string>;previous:Record<string,number>;reason:string}|null>(null);
  const [busy,setBusy]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [message,setMessage]=useState('');
  const [failure,setFailure]=useState('');
  const pending=useRef(false);
  const keys=useRef(new Map<string,string>());
  const idFor=(payload:unknown)=>{
    const key=JSON.stringify(payload);
    if (!keys.current.has(key)) keys.current.set(key,crypto.randomUUID());
    return keys.current.get(key)!;
  };
  const load=async()=>{
    const result=await request(companyId);
    setRecipes(result.recipes); setBatches(result.batches); setLoaded(true);
  };
  useEffect(()=>{void load().catch(e=>setFailure(e.message));},[]);
  const run=async (work:()=>Promise<void>, done:string, refresh=true)=>{
    if (pending.current) return;
    pending.current=true;setBusy(true);setMessage('');setFailure('');
    try {
      await work();
      setMessage(done);
      if (refresh) await load();
    } catch (e) {setFailure(e instanceof Error?e.message:'No se pudo confirmar la operación.');}
    finally {pending.current=false;setBusy(false);}
  };
  const choose=(id:string)=>{
    const r=recipes.find(x=>x.id===id)??null;
    setRecipe(r);setUsed(r?.data.materials??[]);setPacked(r?.data.outputs??[]);
  };
  const productName=(id:string)=>products.find(x=>x.id===id)?.nombre||id;
  const inputOptions=products.filter(p=>p.activo&&['Materia prima','Productos en proceso'].includes(p.clasificacion_inventario||''));
  const outputOptions=products.filter(p=>p.activo&&(p.clasificacion_inventario==='Productos terminados'||p.categoria==='Productos terminados'));

  const rowFields=(rows:Line[], change:(next:Line[])=>void, output:boolean, locked=false)=>{
    const catalog=output?outputOptions:inputOptions;
    return rows.map((line,i)=><div key={i} className="grid grid-cols-[minmax(0,1fr)_100px_auto] items-center gap-2">
      {locked?<span className="text-sm">{productName(line.id)}</span>:<select value={line.id} aria-label={output?'Presentación':'Insumo'}
        className={field} onChange={e=>change(rows.map((x,j)=>j===i?{...x,id:e.target.value}:x))}>
        <option value="">Seleccionar</option>{catalog.map(p=><option key={p.id} value={p.id}>{p.nombre}</option>)}
      </select>}
      <input type="number" aria-label={output?'Unidades envasadas':'Cantidad del insumo'} min={output?1:0.0001} step={output?1:0.0001}
        className={field} value={line.quantity} onChange={e=>change(rows.map((x,j)=>i===j?{...x,quantity:Number(e.target.value)}:x))}/>
      {!locked&&<button type="button" className="px-2 text-rose-700 disabled:opacity-40" aria-label="Quitar línea"
        disabled={rows.length<=(output?2:1)} onClick={()=>change(rows.filter((_,j)=>i!==j))}>×</button>}
    </div>);
  };
  return <section className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5">
    <div className="flex flex-wrap justify-between gap-3"><div><h2 className="text-lg font-bold">Lotes con varias presentaciones</h2>
      <p className="text-sm text-slate-600">Una receta, un consumo. El lote queda retenido y no suma stock para venta hasta su liberación.</p></div>
      <button className="text-sm font-bold text-indigo-700" disabled={busy} onClick={()=>void run(load,'Datos actualizados.',false)}>Actualizar</button></div>
    {message&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-900">{message}</p>}
    {failure&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-900">{failure}</p>}
    {!loaded&&!failure&&<p>Cargando recetas y lotes…</p>}
    <div className="grid gap-5 lg:grid-cols-2">
      <fieldset disabled={busy||!loaded} className="space-y-3 rounded-xl border p-4">
        <legend className="px-1 font-bold">1. Crear receta</legend>
        <label className="block text-sm">Nombre<input className={field} value={name} onChange={e=>setName(e.target.value)}/></label>
        <div className="flex justify-between gap-2"><strong>Insumos por lote</strong><button className="text-sm text-indigo-700" type="button" onClick={()=>setMaterials([...materials,empty()])}>Agregar insumo</button></div>
        {rowFields(materials,setMaterials,false)}
        <p className="text-xs text-slate-600">Usa la unidad del catálogo: por ejemplo, 21 paquetes si la leche está inventariada por paquete.</p>
        <div className="flex justify-between gap-2"><strong>Presentaciones y unidades previstas</strong><button className="text-sm text-indigo-700" type="button" onClick={()=>setOutputs([...outputs,empty()])}>Agregar presentación</button></div>
        {rowFields(outputs,setOutputs,true)}
        <button className={action} onClick={()=>void run(async()=>{
          await request(companyId,'/recipes',{id:idFor({name,materials,outputs}),name,materials,outputs});
          setName('');setMaterials([empty()]);setOutputs([empty(),empty()]);
        },'Receta guardada. No se movió inventario.')}>Guardar receta</button>
      </fieldset>
      <fieldset disabled={busy||!loaded} className="space-y-3 rounded-xl border p-4">
        <legend className="px-1 font-bold">2. Registrar lote retenido</legend>
        <label className="block text-sm">Receta<select className={field} value={recipe?.id||''} onChange={e=>choose(e.target.value)}><option value="">Seleccionar receta</option>{recipes.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        {recipe&&<>
          <label className="block text-sm">Código de lote (empieza con MP-)<input placeholder="MP-20261205-01" className={field} value={code} onChange={e=>setCode(e.target.value)}/></label>
          <div className="grid grid-cols-2 gap-2"><label className="text-sm">Fecha de producción<input className={field} type="date" value={producedOn} onChange={e=>setProducedOn(e.target.value)}/></label>
          <label className="text-sm">Vencimiento (si está validado)<input className={field} type="date" value={expiresOn} onChange={e=>setExpiresOn(e.target.value)}/></label></div>
          <strong>Consumo real</strong>{rowFields(used,setUsed,false,true)}
          <strong>Unidades envasadas</strong>{rowFields(packed,setPacked,true,true)}
          <label className="block text-sm">Observaciones<input className={field} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
          <p className="text-xs text-slate-600">Este paso registra el consumo, pero no pone las presentaciones a la venta.</p>
          <button className={action} onClick={()=>void run(async()=>{
            const payload={recipeId:recipe.id,code,producedOn,expiresOn,notes,materials:used,outputs:packed};
            await request(companyId,'/batches',{id:idFor(payload),...payload});setCode('');setNotes('');choose('');
          },'Lote retenido guardado. Se descontaron los insumos una sola vez.')}>Registrar lote retenido</button>
        </>}
      </fieldset>
    </div>
    <div className="space-y-3"><h3 className="font-bold">Trazabilidad</h3>
      {loaded&&!batches.length&&<p className="text-sm">Aún no hay lotes de varias presentaciones.</p>}
      {batches.map(b=>{
        const active=rectify?.id===b.id?rectify:null;
        const changes=active?b.data.materials.filter(m=>Number(active.quantities[m.id])<m.quantity)
          .map(m=>({id:m.id,before:m.quantity,after:Number(active.quantities[m.id])})):[];
        const ready=!!active?.reason.trim()&&b.data.materials.every(m=>active.previous[m.id]===m.quantity)&&changes.length>0&&b.data.materials.every(m=>{
          const qty=Number(active?.quantities[m.id]);
          return Number.isFinite(qty)&&qty>0&&qty<=m.quantity&&qty===Number(qty.toFixed(4));
        });
        const lotCodes = productionLotCodes(b.batch_code, b.data.outputs);
        return <article key={b.id} className="space-y-2 rounded-xl border p-4 text-sm">
        <p><strong>{b.batch_code}</strong> · {b.data.recipe} · {b.produced_on} · <strong>{b.released_at?'Liberado':'Retenido · No disponible para venta'}</strong></p>
        <p>{b.data.outputs.map(x=>`${x.quantity} × ${x.name}`).join(' · ')}</p>
        <section className="space-y-1 rounded-lg bg-slate-50 p-3" aria-label="Códigos para etiquetas por presentación">
          <p><strong>Códigos para etiquetas</strong></p>
          {b.data.outputs.map(output=>{
            const code = lotCodes.get(output.id);
            const expiry = b.released_at && b.expires_on && /^\d{4}-\d{2}-\d{2}$/.test(b.expires_on)
              ? b.expires_on.split('-').reverse().join('/') : null;
            return <label key={output.id} className="block">
              <span>{output.name}</span>
              <input className={field+' font-mono'} readOnly onFocus={event=>event.currentTarget.select()}
                value={`LOTE ${code}${expiry ? ` · VENCE ${expiry}` : ''}`} />
            </label>;
          })}
          {!b.released_at&&<p className="text-xs text-slate-600">Borrador interno: el vencimiento se muestra al liberar el lote.</p>}
          <p className="text-xs text-slate-600">Coloca el código junto al vencimiento validado, sin reemplazar el SKU ni el código de barras comercial.</p>
        </section>
        <p>Consumo: {b.data.materials.map(x=>`${x.quantity} × ${x.name}`).join(' · ')}</p>
        {Number.isFinite(b.data.materialCostUsd)&&<section className="space-y-1 rounded-lg bg-slate-50 p-3" aria-label="Costos directos del lote">
          <p><strong>Costo directo de insumos: US$ {batchUsd.format(b.data.materialCostUsd)}</strong></p>
          {Array.isArray(b.data.presentationCosts)&&b.data.presentationCosts.map(c=>{
            const output=b.data.outputs.find(x=>x.id===c.id);
            return output&&Number.isFinite(c.unitCostUsd)&&c.unitCostUsd>=0
              ? <p key={output.id}>{output.name}: <strong>US$ {unitUsd.format(c.unitCostUsd)} por unidad</strong></p>
              : null;
          })}
          <p className="text-xs text-slate-600">Según los insumos registrados. No incluye mano de obra ni otros gastos que no se cargaron al lote.</p>
        </section>}
        {b.data.notes&&<p>{b.data.notes}</p>}
        {b.release_reference&&<p>Revisión técnica: {b.release_reference}</p>}
        {b.data.rectifications?.map(r=><p key={r.id}>Consumo rectificado: {r.request.reason}</p>)}
        {!b.released_at&&canRelease&&!b.data.presentationCosts?.length&&
          <button type="button" className="mr-3 font-semibold text-indigo-700" disabled={busy}
            onClick={()=>{setApproval(null);setRectify({id:b.id,reason:'',previous:Object.fromEntries(b.data.materials.map(m=>[m.id,m.quantity])),quantities:Object.fromEntries(
              b.data.materials.map(m=>[m.id,String(m.quantity)]))});}}>Rectificar consumo</button>}
        {active&&<fieldset disabled={busy} className="space-y-2 border-t pt-3">
          <legend className="font-bold">Rectificar el consumo de {b.batch_code}</legend>
          <p>Solo devuelve al inventario la diferencia. No cambia la producción ni libera el lote.</p>
          {b.data.materials.map(m=><label key={m.id} className="block">
            {m.name} · Registrado: {m.quantity}
            <input aria-label={`Consumo corregido de ${m.name}`} className={field} type="number" step={0.0001}
              min={0.0001} max={m.quantity} value={active.quantities[m.id]} onChange={e=>setRectify({...active,
                quantities:{...active.quantities,[m.id]:e.target.value}})}/>
            {Number(active.quantities[m.id])<m.quantity&&<span>Devuelve: {Number((m.quantity-Number(active.quantities[m.id])).toFixed(4))}</span>}
          </label>)}
          <label className="block">Motivo de rectificación<input className={field} maxLength={300} value={active.reason}
            onChange={e=>setRectify({...active,reason:e.target.value})}/></label>
          <button type="button" className={action} disabled={busy||!ready} onClick={()=>void run(async()=>{
            const payload={reason:active.reason.trim(),changes};
            await request(companyId,'/batches/'+b.id+'/rectify-consumption',{operationId:idFor({batchId:b.id,...payload}),...payload});
            setRectify(null);
          },'Consumo rectificado. El lote sigue retenido.')}>Guardar rectificación</button>
          <button type="button" className="ml-3 text-slate-600" onClick={()=>setRectify(null)}>Cancelar</button>
        </fieldset>}
        {!b.released_at&&canRelease&&
          <button className="text-indigo-700 font-semibold" onClick={()=>{setRectify(null);setApproval({id:b.id,reference:'',technicalApproval:false,expiresOn:b.expires_on||''});}}>Registrar liberación</button>}
        {approval?.id===b.id&&<div className="space-y-2 border-t pt-3">
          <label className="block">Vencimiento validado<input type="date" className={field} value={approval.expiresOn} onChange={e=>setApproval({...approval,expiresOn:e.target.value})}/></label>
          <label className="block">Referencia de aprobación técnica<input className={field} value={approval.reference} onChange={e=>setApproval({...approval,reference:e.target.value})}/></label>
          <label className="block"><input type="checkbox" checked={approval.technicalApproval} onChange={e=>setApproval({...approval,technicalApproval:e.target.checked})}/> La persona responsable técnica autorizó este lote para la venta.</label>
          <button className={action} disabled={busy||!approval.technicalApproval||!approval.reference.trim()||!approval.expiresOn} onClick={()=>void run(async()=>{
            await request(companyId,'/batches/'+b.id+'/release',{reference:approval.reference,technicalApproval:approval.technicalApproval,expiresOn:approval.expiresOn});setApproval(null);
          },'Lote liberado; ambas presentaciones se incorporaron al stock de venta.')}>Confirmar liberación</button>
          <button className="ml-3 text-slate-600" onClick={()=>setApproval(null)}>Cancelar</button>
        </div>}
      </article>;})}
    </div>
  </section>;
}

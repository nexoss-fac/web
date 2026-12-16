import React, { useEffect, useId, useState } from 'react';
import { MAX_ORDER_QUANTITY, orderQuantity, productOrderLabel, type OrderCatalogProduct, type OrderProductLine } from '../../domain/orderProducts';

type Props = {
  companyId: string; lines: OrderProductLine[]; disabled: boolean;
  onAdd: (product: OrderCatalogProduct, quantity: string) => boolean;
  onQuantity: (id: string, quantity: number) => void; onRemove: (id: string) => void;
};
type Search = { companyId: string; query: string; status: 'loading' | 'ready' | 'error'; products: OrderCatalogProduct[] };

export function OrderProductsPicker({ companyId, lines, disabled, onAdd, onQuantity, onRemove }: Props) {
  const id=useId();
  const [text,setText]=useState('');
  const [search,setSearch]=useState<Search|null>(null);
  const [selection,setSelection]=useState<{companyId:string;product:OrderCatalogProduct}|null>(null);
  const product=selection?.companyId===companyId?selection.product:null;
  const [refresh,setRefresh]=useState(0);
  const [quantity,setQuantity]=useState('1');
  const [error,setError]=useState('');
  const normalized=text.trim().slice(0,80);
  const query=normalized.length>=2?normalized:'';
  const visible=search?.companyId===companyId && search.query===query ? search : null;
  useEffect(()=>{
    if(!companyId || disabled)return;
    const abort=new AbortController();
    setSearch({companyId,query,status:'loading',products:[]});
    const timer=setTimeout(async()=>{
      try {
        const response=await fetch('/api/customer-orders/products?q='+encodeURIComponent(query),{
          headers:{'X-Company-Id':companyId},cache:'no-store',signal:abort.signal,
        });
        if(!response.ok)throw Error();
        const data=await response.json();
        if(!Array.isArray(data.products))throw Error();
        if(!abort.signal.aborted)setSearch({companyId,query,status:'ready',products:data.products});
      } catch { if(!abort.signal.aborted)setSearch({companyId,query,status:'error',products:[]}); }
    },query?250:0);
    return ()=>{clearTimeout(timer);abort.abort();};
  },[query, companyId, disabled, refresh]);
  const add=()=>{
    if(!product || !onAdd(product,quantity)) {
      setError('Indica una cantidad entera válida sin exceder el límite del pedido.');
      return;
    }
    setSelection(null);setText('');setQuantity('1');setError('');
  };
  return <section className="mt-4 space-y-2 rounded-xl border border-slate-200 p-3" aria-labelledby={id}>
    <h3 id={id} className="text-sm font-semibold text-slate-800">Productos del catálogo</h3>
    <p id={id+'-instructions'} className="text-xs text-slate-600">
      Elige un producto, pon la cantidad y toca «Agregar producto». Repite para cada presentación.
    </p>
    <label className="block text-xs text-slate-600">Filtrar catálogo (opcional)
      <input type="search" value={text} onChange={e=>{setText(e.target.value);setSelection(null);setError('');}}
        disabled={disabled} className="mt-1 block w-full rounded-lg border p-2 text-sm"
        placeholder="Nombre, presentación o SKU" autoComplete="off"/>
    </label>
    <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto]">
      <label className="min-w-0 text-xs text-slate-600">Producto de venta
        <select value={product?.id??''}
          onChange={e=>{
            const chosen=visible?.products.find(item=>item.id===e.target.value);
            setSelection(chosen?{companyId,product:chosen}:null);setError('');
          }}
          disabled={disabled||visible?.status!=='ready'||!visible.products.length}
          aria-describedby={id+'-instructions'}
          className="mt-1 block w-full rounded-lg border p-2 text-base disabled:opacity-60">
          <option value="">{visible?.status==='ready'?'Elige del catálogo':'Catálogo de productos'}</option>
          {visible?.products.map(item=><option key={item.id} value={item.id}>{productOrderLabel(item)}</option>)}
        </select>
      </label>
      <label className="text-xs text-slate-600">Cantidad
        <input aria-label="Cantidad a agregar" type="number" inputMode="numeric" value={quantity} min={1} max={MAX_ORDER_QUANTITY} step={1}
          onChange={e=>{setQuantity(e.target.value);setError('');}} disabled={disabled}
          className="mt-1 block w-full rounded-lg border p-2 text-sm"/>
      </label>
      <button type="button" disabled={disabled||!product} onClick={add}
        className="rounded-lg bg-indigo-50 px-3 py-2 text-sm font-semibold text-indigo-800 disabled:opacity-50">Agregar producto</button>
    </div>
    {(!visible || visible.status==='loading') && !disabled && <p role="status" className="text-xs text-slate-500">Cargando productos…</p>}
    {visible?.status==='error' && <p role="status" className="text-xs text-slate-500">El catálogo no está disponible. <button type="button" onClick={()=>setRefresh(old=>old+1)} disabled={disabled} className="font-semibold underline">Reintentar</button> o agrega una línea manual.</p>}
    {visible?.status==='ready' && !visible.products.length && <p role="status" className="text-xs text-slate-500">No encontramos productos de venta{query?' que coincidan':''}.</p>}
    {visible?.status==='ready' && visible.products.length===(query?10:40) && <p className="text-xs text-slate-500">Usa el filtro para encontrar más productos.</p>}
    {error&&<p role="alert" className="text-xs text-rose-700">{error}</p>}
    {!!lines.length && <div className="space-y-2"><p role="status" className="text-xs font-semibold text-slate-700">Productos del pedido: {lines.length}</p><ul aria-label="Productos del pedido" className="space-y-2">
      {lines.map(line=><li key={line.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-2 py-1.5">
        <span className="min-w-32 flex-1 break-words text-sm">{productOrderLabel(line)}</span>
        <input aria-label={`Cantidad de ${productOrderLabel(line)}`} type="number" min={1} max={MAX_ORDER_QUANTITY} step={1} disabled={disabled}
          className="w-20 rounded border p-1 text-sm" value={line.quantity} onChange={e=>{
            const qty=orderQuantity(e.target.value);
            if(qty===null) {setError('Usa una cantidad entera mayor que cero.');return;}
            setError('');onQuantity(line.id,qty);
          }}/>
        <button type="button" disabled={disabled} onClick={()=>onRemove(line.id)}
          aria-label={`Quitar ${productOrderLabel(line)}`} className="rounded px-2 py-1 text-xs font-semibold text-rose-700">Quitar</button>
      </li>)}
    </ul></div>}
  </section>;
}

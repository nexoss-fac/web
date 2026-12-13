import React, { useEffect, useId, useState } from 'react';
import { MAX_ORDER_QUANTITY, orderQuantity, productOrderLabel, type OrderCatalogProduct, type OrderProductLine } from '../../domain/orderProducts';

type Props = {
  companyId: string; lines: OrderProductLine[]; disabled: boolean;
  onAdd: (product: OrderCatalogProduct, quantity: string) => boolean;
  onQuantity: (id: string, quantity: number) => void; onRemove: (id: string) => void;
};
type Search = { query: string; status: 'loading' | 'ready' | 'error'; products: OrderCatalogProduct[] };

export function OrderProductsPicker({ companyId, lines, disabled, onAdd, onQuantity, onRemove }: Props) {
  const id=useId();
  const [text,setText]=useState('');
  const [catalogOpen,setCatalogOpen]=useState(false);
  const [search,setSearch]=useState<Search|null>(null);
  const [product,setProduct]=useState<OrderCatalogProduct|null>(null);
  const [quantity,setQuantity]=useState('1');
  const [error,setError]=useState('');
  const query=text.trim().slice(0,80);
  const visible=search?.query===query ? search : null;
  useEffect(()=>{
    if((!catalogOpen && query.length<2) || query.length===1 || product || !companyId || disabled)return;
    const abort=new AbortController();
    setSearch({query,status:'loading',products:[]});
    const timer=setTimeout(async()=>{
      try {
        const response=await fetch('/api/customer-orders/products?q='+encodeURIComponent(query),{
          headers:{'X-Company-Id':companyId},cache:'no-store',signal:abort.signal,
        });
        if(!response.ok)throw Error();
        const data=await response.json();
        if(!Array.isArray(data.products))throw Error();
        if(!abort.signal.aborted)setSearch({query,status:'ready',products:data.products});
      } catch { if(!abort.signal.aborted)setSearch({query,status:'error',products:[]}); }
    },250);
    return ()=>{clearTimeout(timer);abort.abort();};
  },[query, catalogOpen, product, companyId, disabled]);
  const add=()=>{
    if(!product || !onAdd(product,quantity)) {
      setError('Indica una cantidad entera válida sin exceder el límite del pedido.');
      return;
    }
    setProduct(null);setText('');setCatalogOpen(false);setQuantity('1');setError('');
  };
  return <section className="mt-4 space-y-2 rounded-xl border border-slate-200 p-3" aria-labelledby={id}>
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 id={id} className="text-sm font-semibold text-slate-800">Productos del catálogo</h3>
      <button type="button" disabled={disabled} aria-expanded={catalogOpen && !product} onClick={()=>{
        const open=!catalogOpen || !!product || !!query;
        setText('');setProduct(null);setCatalogOpen(open);setError('');
      }} className="rounded-lg border px-3 py-1.5 text-xs font-semibold text-indigo-800">{catalogOpen&&!product&&!query?'Cerrar catálogo':'Ver catálogo'}</button>
    </div>
    <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto]">
      <label className="min-w-0 text-xs text-slate-600">Producto
        <input value={text} onChange={e=>{setText(e.target.value);setProduct(null);setError('');}} disabled={disabled}
          className="mt-1 block w-full rounded-lg border p-2 text-sm" placeholder="Busca por nombre, presentación o SKU" autoComplete="off"/>
      </label>
      <label className="text-xs text-slate-600">Cantidad
        <input aria-label="Cantidad a agregar" type="number" value={quantity} min={1} max={MAX_ORDER_QUANTITY} step={1}
          onChange={e=>{setQuantity(e.target.value);setError('');}} disabled={disabled}
          className="mt-1 block w-full rounded-lg border p-2 text-sm"/>
      </label>
      <button type="button" disabled={disabled||!product} onClick={add}
        className="rounded-lg bg-indigo-50 px-3 py-2 text-sm font-semibold text-indigo-800 disabled:opacity-50">Agregar producto</button>
    </div>
    {!product && (query.length>=2 || catalogOpen && !query) && <div className="max-h-56 overflow-auto rounded-lg border border-slate-100">
      {!visible || visible.status==='loading'
        ? <p role="status" className="p-2 text-sm text-slate-500">Buscando productos…</p>
        : visible.status==='error'
          ? <p role="status" className="p-2 text-sm text-slate-500">El catálogo no está disponible. Puedes intentar de nuevo o agregar una línea manual.</p>
          : visible.products.length
            ? <ul aria-label="Productos encontrados">{visible.products.map(item=><li key={item.id}>
                <button type="button" disabled={disabled} className="w-full break-words px-3 py-2 text-left text-sm hover:bg-indigo-50"
                  onClick={()=>{setProduct(item);setText(productOrderLabel(item));setError('');}}>{productOrderLabel(item)}</button>
              </li>)}{!query&&visible.products.length===40&&<li className="p-2 text-xs text-slate-500">Se muestran 40 productos. Busca por nombre, presentación o SKU para encontrar otros.</li>}</ul>
            : <p role="status" className="p-2 text-sm text-slate-500">No encontramos productos de venta que coincidan.</p>}
    </div>}
    {error&&<p role="alert" className="text-xs text-rose-700">{error}</p>}
    {!!lines.length && <ul aria-label="Productos del pedido" className="space-y-2">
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
    </ul>}
  </section>;
}

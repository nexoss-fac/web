import React,{useEffect,useState} from 'react';

export type OrderCustomerOption = {
  id:string; nombre:string; apellido?:string; trade_name?:string; documento?:string; telefono?:string; direccion?:string;
};
export type OrderProductOption = { id:string; nombre:string; sku?:string };
export const orderCustomerName = (customer:OrderCustomerOption) =>
  [customer.nombre,customer.apellido].filter(Boolean).join(' ').trim() || customer.trade_name || '';

type Results<T> = {query:string;rows:T[];error?:string};

function OrderDirectoryPicker<T extends {id:string}>({companyId,disabled,title,searchLabel,endpoint,responseKey,render,onChoose,unavailable}:{
  companyId:string;disabled:boolean;title:string;searchLabel:string;endpoint:string;responseKey:string;
  render:(item:T)=>React.ReactNode;onChoose:(item:T)=>void;unavailable?:string;
}){
 const [open,setOpen]=useState(false);
 const [search,setSearch]=useState('');
 const [result,setResult]=useState<Results<T>>();
 const query=search.trim();
 useEffect(()=>{
  if(!open)return;
  const controller=new AbortController();
  const timer=window.setTimeout(async()=>{
   try{
    const response=await fetch(endpoint+encodeURIComponent(query),{
     cache:'no-store',signal:controller.signal,headers:{'X-Company-Id':companyId},
    });
    const data=await response.json();
    if(!response.ok||!Array.isArray(data[responseKey]))throw new Error('No se pudo consultar la lista.');
    if(!controller.signal.aborted)setResult({query,rows:data[responseKey]});
   }catch{
    if(!controller.signal.aborted)setResult({query,rows:[],error:'No se pudo consultar la lista. Puedes seguir llenando el pedido manualmente.'});
   }
  },180);
  return()=>{window.clearTimeout(timer);controller.abort();};
 },[companyId,endpoint,responseKey,open,query]);
 const current=result?.query===query?result:undefined;
 function close(){setOpen(false);setSearch('');setResult(undefined);}
 return <div className="space-y-2">
  <button type="button" className="rounded border border-indigo-200 px-3 py-1.5 text-sm font-semibold text-indigo-700"
   disabled={disabled} aria-expanded={open} onClick={()=>open?close():setOpen(true)}>{title}</button>
  {!open&&unavailable&&<p role="status" className="text-xs text-slate-600">{unavailable}</p>}
  {open&&<div className="space-y-2 rounded-lg border bg-slate-50 p-2">
   <label className="block text-xs font-medium">{searchLabel}
    <input className="mt-1 w-full rounded border bg-white p-2 text-sm" disabled={disabled} maxLength={80}
     value={search} onChange={event=>setSearch(event.target.value)} />
   </label>
   {!current&&<p role="status" className="text-xs">Buscando…</p>}
   {current?.error&&<p role="alert" className="text-xs text-rose-700">{current.error}</p>}
   {current&&!current.error&&!current.rows.length&&<p className="text-xs">No hay coincidencias. Puedes rellenar el pedido manualmente.</p>}
   {!!current?.rows.length&&<ul className="max-h-48 divide-y overflow-y-auto" aria-label="Resultados">
    {current.rows.map(item=><li key={item.id}><button type="button" disabled={disabled} className="w-full break-words px-2 py-2 text-left text-sm hover:bg-indigo-100"
     onClick={()=>{onChoose(item);close();}}>{render(item)}</button></li>)}
   </ul>}
  </div>}
 </div>;
}

export function OrderCustomerPicker({companyId,disabled,onChoose}:{companyId:string;disabled:boolean;onChoose:(option:OrderCustomerOption)=>void}){
 return <OrderDirectoryPicker companyId={companyId} disabled={disabled} title="Elegir cliente registrado"
  searchLabel="Buscar por nombre o RIF" endpoint="/api/contacts?tipo=cliente&view=customer_order&q=" responseKey="contacts"
  render={(item:OrderCustomerOption)=><>{orderCustomerName(item)}{item.trade_name&&item.trade_name!==orderCustomerName(item)?' · '+item.trade_name:''}{item.documento?' · '+item.documento:''}</>}
  onChoose={onChoose}/>;
}

export function OrderProductPicker({companyId,disabled,onChoose,unavailable}:{companyId:string;disabled:boolean;onChoose:(option:OrderProductOption)=>void;unavailable?:string}){
 return <OrderDirectoryPicker companyId={companyId} disabled={disabled} title="Agregar producto del catálogo"
  searchLabel="Buscar producto por nombre o SKU" endpoint="/api/customer-orders/products?q=" responseKey="products"
  render={(item:OrderProductOption)=><>{item.nombre}{item.sku?' · '+item.sku:''}</>} onChoose={onChoose} unavailable={unavailable}/>;
}

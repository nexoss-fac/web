import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ClipboardList, Plus, RefreshCw, Truck, CheckCircle2 } from 'lucide-react';
import { OrderDeliveryProofPanel,uploadOrderDeliveryProof } from './OrderDeliveryProofPanel';

import {OrderCustomerPicker, OrderProductPicker, orderCustomerName, type OrderProductOption} from './OrderDirectoryPickers';

type OrderItem = { productId?: string; name: string; sku?: string; quantity: number; approvedQuantity?: number; deliveredQuantity?: number; unitPrice?: number };
type InvoiceOption = { id: string; numero_factura: string; cliente_nombre: string; cliente_apellido: string; cliente_rif: string; total_usd: number; condicion_pago: string };
type CustomerOrder = {
  id: string; order_number: string; customer_document: string; customer_name: string;
  customer_phone: string; customer_address: string; branch_name: string; branch_address: string;
  requested_delivery_date: string | null; status: string; items: OrderItem[] | string;
  notes: string; invoice_sale_id: string | null; created_at: string;
};
async function api<T>(companyId: string, url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache:'no-store', headers: { 'X-Company-Id':companyId, ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Error HTTP ${response.status}`);
  return data as T;
}
const parseOrderItems = (value: OrderItem[] | string): OrderItem[] => {
  if (Array.isArray(value)) return value;
  try {
    const parsed: unknown = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed as OrderItem[] : [];
  } catch {
    return [];
  }
};
const statusLabel: Record<string,string> = { pending:'Pendiente', approved:'Aprobado', preparing:'En preparación', dispatched:'Despachado', partial:'Despacho parcial', cancelled:'Cancelado' };

export const CustomerOrdersManager: React.FC<{companyId:string;companyName:string;deliveryProofEnabled:boolean}> = ({companyId,companyName,deliveryProofEnabled}) => {
  const [orders,setOrders] = useState<CustomerOrder[]>([]);
  const [invoices,setInvoices] = useState<InvoiceOption[]>([]);
  const [customerName,setCustomerName] = useState('');
  const [document,setDocument] = useState('');
  const [phone,setPhone] = useState('');
  const [address,setAddress] = useState('');
  const [branch,setBranch] = useState('');
  const [branchAddress,setBranchAddress] = useState('');
  const [deliveryDate,setDeliveryDate] = useState('');
  const [itemsText,setItemsText] = useState('');
  const [notes,setNotes] = useState('');
  const [catalogRows,setCatalogRows]=useState<OrderItem[]>([]);
  const [catalogNote,setCatalogNote]=useState('');
  function chooseProduct(product:OrderProductOption) {
    if(catalogRows.some(item=>item.productId===product.id)){
      setCatalogNote('Este producto ya está en el pedido. Cambia la cantidad en su fila.');
      return;
    }
    if(catalogRows.length>=100){setCatalogNote('Ya hay 100 productos en el pedido.');return;}
    setCatalogNote('');
    setCatalogRows(rows=>rows.length>=100||rows.some(item=>item.productId===product.id)?rows:
      [...rows,{productId:product.id,name:product.nombre,sku:product.sku,quantity:1}]);
  }
  const [invoiceIds,setInvoiceIds] = useState<Record<string,string>>({});
  const [quantityEdits,setQuantityEdits] = useState<Record<string,string>>({});
  const [priceEdits,setPriceEdits] = useState<Record<string,string>>({});
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const [deliveryFiles,setDeliveryFiles]=useState<Record<string,File|undefined>>({});
  const [proofRevisions,setProofRevisions]=useState<Record<string,number>>({});
  const scope=useRef<AbortController|null>(null);
  useEffect(()=>{const c=new AbortController();scope.current=c;return()=>c.abort();},[companyId]);
  const load=useCallback(async()=>{
    const signal=scope.current?.signal;if(!signal||signal.aborted)return;
    try{
      const [result,invoiceResult]=await Promise.all([
        api<{orders:CustomerOrder[]}>(companyId,'/api/customer-orders',{signal}),
        api<{invoices:InvoiceOption[]}>(companyId,'/api/customer-orders/invoices',{signal}),
      ]);
      if(!signal.aborted){setOrders(result.orders||[]);setInvoices(invoiceResult.invoices||[]);setError('');}
    }catch(error){if(!signal.aborted)setError(error instanceof Error?error.message:'No se pudieron cargar los pedidos.');}
  },[companyId]);
  useEffect(()=>{void load();},[load]);
  const savedProof=(orderId:string)=>{
    setDeliveryFiles(old=>({...old,[orderId]:undefined}));
    setProofRevisions(old=>({...old,[orderId]:(old[orderId]||0)+1}));
  };
  const saveExistingProof=async(order:CustomerOrder)=>{
    const file=deliveryFiles[order.id],signal=scope.current?.signal;
    if(!deliveryProofEnabled||!file||!order.invoice_sale_id||!signal||signal.aborted||busy)return;
    setBusy(true);setError('');setNotice('');
    try{
      await uploadOrderDeliveryProof(companyId,order.id,order.invoice_sale_id,file,signal);
      if(!signal.aborted){savedProof(order.id);setNotice('Comprobante de entrega guardado en el pedido.');}
    }catch(error){if(!signal.aborted)setError(error instanceof Error?error.message:'No se pudo guardar el comprobante.');}
    finally{if(!signal.aborted)setBusy(false);}
  };
  const create = async () => {
    const manual = itemsText.split('\n').map(line=>line.trim()).filter(Boolean).map(line=>{
      const match = /^(.*?)(?:\s*[xX*]\s*(\d+))?$/.exec(line);
      return { name: (match?.[1]||line).trim(), quantity: Math.max(1,Number(match?.[2]||1)) };
    });
    const items=[...catalogRows,...manual];
    if(items.length>100){setError('Un pedido admite hasta 100 renglones. Reduce la lista antes de continuar.');return;}
    const nameKey=(name:string)=>name.toLocaleLowerCase('es-VE').trim().replace(/\s+/g,' ');
    if(manual.some(line=>catalogRows.some(item=>nameKey(item.name)===nameKey(line.name)))){
      setError('Hay un producto del catálogo repetido en las líneas manuales. Usa una sola fila y ajusta la cantidad.');
      return;
    }
    if(!customerName.trim()||!items.length){setError('Indica el nombre del cliente y los productos con cantidades.');return;}
    setBusy(true);setError('');setNotice('');
    try{
      await api(companyId,'/api/customer-orders',{method:'POST',signal:scope.current?.signal,body:JSON.stringify({customerName,customerDocument:document,customerPhone:phone,customerAddress:address,branchName:branch,branchAddress,requestedDeliveryDate:deliveryDate||null,items,notes})});
      setCustomerName('');setDocument('');setPhone('');setAddress('');setBranch('');setBranchAddress('');setDeliveryDate('');setItemsText('');setNotes('');setCatalogRows([]);setCatalogNote('');
      setNotice('Pedido registrado. Todavía no genera deuda ni descuenta inventario.');await load();
    }catch(e){setError(e instanceof Error?e.message:'No se pudo registrar el pedido.');}finally{setBusy(false);}
  };
  const transition = async(order:CustomerOrder,status:string)=>{
    const signal=scope.current?.signal;
    if(!signal||signal.aborted||busy)return;
    setBusy(true);setError('');setNotice('');
    const staged=deliveryProofEnabled&&(status==='dispatched'||status==='partial')?deliveryFiles[order.id]:undefined;
    try{
      const result=await api<{order:CustomerOrder}>(companyId,`/api/customer-orders/${encodeURIComponent(order.id)}`,{method:'PATCH',signal,body:JSON.stringify({status,invoiceSaleId:invoiceIds[order.id]||order.invoice_sale_id||undefined,items:parseOrderItems(order.items).map((item:OrderItem,index:number)=>({...item,approvedQuantity:Number(quantityEdits[`${order.id}-${index}-approved`]??item.approvedQuantity??item.quantity),deliveredQuantity:Number(quantityEdits[`${order.id}-${index}-delivered`]??item.deliveredQuantity??0),unitPrice:Number(priceEdits[`${order.id}-${index}`]??item.unitPrice??0)}))})});
      if(signal.aborted)return;
      // Preserve the saved order even if the optional, separate upload fails.
      if(result.order)setOrders(current=>current.map(row=>row.id===result.order.id?result.order:row));
      setNotice(`Pedido ${order.order_number}: ${statusLabel[status]||status}.`);
      let proofError='';
      if(staged){
        try{
          if(result.order?.id!==order.id||!result.order.invoice_sale_id)throw new Error('No se confirmó el vínculo de la factura.');
          await uploadOrderDeliveryProof(companyId,result.order.id,result.order.invoice_sale_id,staged,signal);
          if(signal.aborted)return;
          savedProof(order.id);setNotice(`Pedido ${order.order_number}: ${statusLabel[status]||status}. Comprobante guardado.`);
        }catch(error){proofError=error instanceof Error?error.message:'No se pudo guardar el comprobante.';}
      }
      await load();
      if(proofError&&!signal.aborted)setError(`El despacho quedó registrado. No repitas el despacho: vuelve a guardar solo el comprobante. ${proofError}`);
    }catch(error){if(!signal.aborted)setError(error instanceof Error?error.message:'No se pudo actualizar el pedido.');}
    finally{if(!signal.aborted)setBusy(false);}
  };
  return <div className="mx-auto max-w-6xl space-y-5">
    <header className="rounded-2xl bg-gradient-to-r from-slate-900 to-indigo-900 p-6 text-white">
      <div className="flex items-center gap-3"><ClipboardList className="h-7 w-7"/><div><p className="text-xs font-bold uppercase tracking-widest text-indigo-200">{companyName || 'Operación comercial'}</p><h1 className="text-2xl font-black">Pedidos</h1></div></div>
      <p className="mt-2 text-sm text-indigo-100">Solicitudes de supermercados y sucursales, aprobación, preparación, despacho y vínculo con la factura.</p>
    </header>
    {error&&<div role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</div>}
    {notice&&<div role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="mb-4 flex items-center gap-2 font-bold"><Plus className="h-5 w-5 text-indigo-600"/> Registrar solicitud de pedido</h2>
      {deliveryProofEnabled&&<div className="mb-3">
        <OrderCustomerPicker key={companyId} companyId={companyId} disabled={busy} onChoose={customer=>{
          setCustomerName(orderCustomerName(customer));setDocument(customer.documento||'');
          setPhone(customer.telefono||'');setAddress(customer.direccion||'');
        }}/>
        <p className="mt-1 text-xs text-slate-500">Puedes ajustar los datos y la dirección de entrega para este pedido sin cambiar la ficha del cliente.</p>
      </div>}
      <div className="grid gap-3 sm:grid-cols-2">
        <input value={customerName} onChange={e=>setCustomerName(e.target.value)} placeholder="Supermercado / cliente *" className="rounded-lg border p-3 text-sm"/>
        <input value={document} onChange={e=>setDocument(e.target.value)} placeholder="RIF / documento" className="rounded-lg border p-3 text-sm"/>
        <input value={phone} onChange={e=>setPhone(e.target.value)} placeholder="Teléfono" className="rounded-lg border p-3 text-sm"/>
        <input value={address} onChange={e=>setAddress(e.target.value)} placeholder="Dirección principal del cliente" className="rounded-lg border p-3 text-sm"/>
        <input value={branch} onChange={e=>setBranch(e.target.value)} placeholder="Nombre de sucursal / anaquel" className="rounded-lg border p-3 text-sm"/>
        <input value={branchAddress} onChange={e=>setBranchAddress(e.target.value)} placeholder="Dirección de la sucursal" className="rounded-lg border p-3 text-sm"/>
        <label className="text-xs text-slate-600">Fecha solicitada de entrega<input type="date" value={deliveryDate} onChange={e=>setDeliveryDate(e.target.value)} className="mt-1 w-full rounded-lg border p-3 text-sm"/></label>
        <textarea value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Observaciones del pedido" className="rounded-lg border p-3 text-sm"/>
      </div>
      {deliveryProofEnabled&&<div className="mt-3 space-y-2">
        <OrderProductPicker key={companyId} companyId={companyId} disabled={busy} onChoose={chooseProduct} unavailable={catalogNote}/>
        {!!catalogRows.length&&<ul aria-label="Productos del pedido" className="divide-y rounded border">
          {catalogRows.map(item=><li key={item.productId} className="flex flex-wrap items-center gap-2 p-2 text-sm">
            <span className="min-w-32 flex-1">{item.name}{item.sku?' · '+item.sku:''}</span>
            <label className="text-xs">Cantidad<input type="number" min="1" max="100000" disabled={busy} aria-label={'Cantidad de '+item.name}
              className="ml-1 w-20 rounded border p-1" value={item.quantity||''}
              onChange={e=>{const value=e.currentTarget.value;setCatalogRows(rows=>rows.map(row=>row.productId===item.productId?{...row,quantity:value===''?0:Math.min(100000,Math.max(1,Math.floor(Number(value)||1)))}:row));}}
              onBlur={()=>setCatalogRows(rows=>rows.map(row=>row.productId===item.productId&&!row.quantity?{...row,quantity:1}:row))}/>
            </label>
            <button type="button" className="text-xs font-semibold text-rose-700" disabled={busy} aria-label={'Quitar '+item.name}
              onClick={()=>{setCatalogRows(rows=>rows.filter(row=>row.productId!==item.productId));setCatalogNote('');}}>Quitar</button>
          </li>)}
        </ul>}
      </div>}
      <label className="mt-3 block text-xs text-slate-600">{deliveryProofEnabled?'Productos manuales (opcional, si no están en el catálogo)':'Productos y cantidades'} · un producto por línea
        <textarea value={itemsText} onChange={e=>setItemsText(e.target.value)} rows={deliveryProofEnabled?2:4} placeholder="Ej. Producto x 12" className="mt-1 w-full rounded-lg border p-3 text-sm"/>
      </label>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-slate-500">Crear pedido no reserva ni descuenta mercancía y no genera deuda.</p><button disabled={busy} onClick={()=>void create()} className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">Registrar pedido</button></div>
    </section>
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex items-center justify-between"><h2 className="font-bold">Seguimiento de pedidos</h2><button onClick={()=>void load()} className="rounded-lg border p-2" aria-label="Actualizar"><RefreshCw className="h-4 w-4"/></button></div>
      <div className="space-y-3">
        {orders.map(order=>{
          const items=parseOrderItems(order.items);
          return <article key={order.id} className="rounded-xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-bold">{order.order_number} · {order.customer_name}</p><p className="text-xs text-slate-500">{order.customer_document||'Sin RIF'} · {order.customer_phone||'Sin teléfono'}</p></div><span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold">{statusLabel[order.status]||order.status}</span></div>
            <div className="mt-2 grid gap-1 text-xs text-slate-600 sm:grid-cols-2"><p>Dirección cliente: {order.customer_address||'No indicada'}</p><p>Sucursal: {order.branch_name||'Principal'} · {order.branch_address||order.customer_address||'Sin dirección'}</p><p>Entrega solicitada: {order.requested_delivery_date?new Date(order.requested_delivery_date).toLocaleDateString():'Sin fecha'}</p><p>Factura: {order.invoice_sale_id||'Pendiente de vincular'}</p></div>
            <ul className="mt-3 space-y-2 text-sm">{items.map((item:OrderItem,i:number)=><li key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-2"><span className="min-w-32 flex-1">{item.name} · solicitado {item.quantity}</span>{["pending","approved"].includes(order.status)&&<label className="text-xs text-slate-500">Aprobar <input aria-label="Cantidad aprobada" type="number" min="0" max={item.quantity} value={quantityEdits[`${order.id}-${i}-approved`]??item.approvedQuantity??item.quantity} onChange={e=>setQuantityEdits(old=>({...old,[`${order.id}-${i}-approved`]:e.target.value}))} className="ml-1 w-20 rounded border p-1 text-sm"/></label>}{["preparing","partial"].includes(order.status)&&<label className="text-xs text-slate-500">Entregar <input aria-label="Cantidad entregada" type="number" min="0" max={item.approvedQuantity??item.quantity} value={quantityEdits[`${order.id}-${i}-delivered`]??item.deliveredQuantity??0} onChange={e=>setQuantityEdits(old=>({...old,[`${order.id}-${i}-delivered`]:e.target.value}))} className="ml-1 w-20 rounded border p-1 text-sm"/></label>}<span className="text-xs text-slate-500">Aprobado {item.approvedQuantity??item.quantity} · Entregado {item.deliveredQuantity??0}</span>{["pending","approved"].includes(order.status)&&<label className="text-xs text-slate-500">Precio unit. $ <input aria-label="Precio unitario aprobado" type="number" min="0" step="0.01" value={priceEdits[`${order.id}-${i}`]??item.unitPrice??0} onChange={e=>setPriceEdits(old=>({...old,[`${order.id}-${i}`]:e.target.value}))} className="ml-1 w-24 rounded border p-1 text-sm"/></label>}<span className="text-xs font-semibold">Subtotal ${(Number(priceEdits[`${order.id}-${i}`]??item.unitPrice??0)*Number(quantityEdits[`${order.id}-${i}-approved`]??item.approvedQuantity??item.quantity)).toFixed(2)}</span></li>)}</ul>
            {order.notes&&<p className="mt-2 text-xs text-slate-500">Nota: {order.notes}</p>}
            {order.status==='preparing'||order.status==='partial'?<div className="mt-3 flex flex-col gap-2 sm:flex-row"><select value={invoiceIds[order.id]??order.invoice_sale_id??''} onChange={e=>setInvoiceIds(old=>({...old,[order.id]:e.target.value}))} className="min-w-0 flex-1 rounded-lg border p-2 text-sm"><option value="">Vincular factura creada en Ventas…</option>{invoices.filter(invoice=>!order.customer_document||!invoice.cliente_rif||invoice.cliente_rif.replace(/[.\s-]/g,'').toUpperCase()===order.customer_document.replace(/[.\s-]/g,'').toUpperCase()).map(invoice=><option key={invoice.id} value={invoice.id}>{invoice.numero_factura} · {invoice.cliente_nombre} · ${Number(invoice.total_usd).toFixed(2)} · {invoice.condicion_pago}</option>)}</select><button disabled={busy} onClick={()=>void transition(order,'dispatched')} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-bold text-white"><Truck className="mr-1 inline h-4 w-4"/>Confirmar despacho</button><button disabled={busy} onClick={()=>void transition(order,'partial')} className="rounded-lg border border-amber-300 px-3 py-2 text-sm font-bold text-amber-800">Despacho parcial</button></div>:null}
            {deliveryProofEnabled&&['preparing','partial','dispatched'].includes(order.status)&&
              <OrderDeliveryProofPanel companyId={companyId} orderId={order.id} busy={busy} revision={proofRevisions[order.id]||0}
                file={deliveryFiles[order.id]} onFile={file=>setDeliveryFiles(old=>({...old,[order.id]:file}))}
                canSave={Boolean(order.invoice_sale_id)&&['partial','dispatched'].includes(order.status)&&
                  (!invoiceIds[order.id]||invoiceIds[order.id]===order.invoice_sale_id)}
                onSave={()=>void saveExistingProof(order)}/>}
            <div className="mt-3 flex flex-wrap gap-2">
              {order.status==='pending'&&<button disabled={busy} onClick={()=>void transition(order,'approved')} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white">Aprobar pedido</button>}
              {order.status==='approved'&&<button disabled={busy} onClick={()=>void transition(order,'preparing')} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white">Enviar a preparación</button>}
              {['pending','approved','preparing'].includes(order.status)&&<button disabled={busy} onClick={()=>void transition(order,'cancelled')} className="rounded-lg border px-3 py-2 text-xs font-bold text-rose-700">Cancelar</button>}
              {order.status==='dispatched'&&<span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700"><CheckCircle2 className="h-4 w-4"/>Despachado y vinculado a factura</span>}
            </div>
          </article>;
        })}
        {orders.length===0&&<p className="py-8 text-center text-sm text-slate-500">Aún no hay pedidos registrados.</p>}
      </div>
    </section>
  </div>;
};

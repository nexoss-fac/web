import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardList, Plus, RefreshCw, Truck, CheckCircle2 } from 'lucide-react';
import { OrderCustomerPicker } from './OrderCustomerPicker';
import { OrderProductsPicker } from './OrderProductsPicker';
import { addOrderProduct, MAX_ORDER_LINES, parseManualOrderLines, type OrderProductLine } from '../../domain/orderProducts';
import { editOrderCustomerIdentity, emptyOrderCustomer, selectOrderCustomer } from '../../domain/orderCustomerDraft';

type OrderItem = { productId?: string; name: string; sku?: string; quantity: number; approvedQuantity?: number; deliveredQuantity?: number; unitPrice?: number };
type InvoiceOption = { id: string; numero_factura: string; cliente_nombre: string; cliente_apellido: string; cliente_rif: string; total_usd: number; condicion_pago: string };
type CustomerOrder = {
  id: string; order_number: string; customer_document: string; customer_name: string;
  customer_phone: string; customer_address: string; branch_name: string; branch_address: string;
  requested_delivery_date: string | null; status: string; items: OrderItem[] | string;
  notes: string; invoice_sale_id: string | null; created_at: string;
};
async function api<T>(companyId: string, url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set('Content-Type', 'application/json');
  headers.set('X-Company-Id', companyId);
  const response = await fetch(url, { ...init, headers });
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

export const CustomerOrdersManager: React.FC<{ companyId: string; companyName: string; canPick: boolean }> = ({ companyId, companyName, canPick }) => {
  const [orders,setOrders] = useState<CustomerOrder[]>([]);
  const [invoices,setInvoices] = useState<InvoiceOption[]>([]);
  const [customer,setCustomer] = useState(emptyOrderCustomer);
  const [deliveryDate,setDeliveryDate] = useState('');
  const [itemsText,setItemsText] = useState('');
  const [catalogLines,setCatalogLines] = useState<OrderProductLine[]>([]);
  const [notes,setNotes] = useState('');
  const [invoiceIds,setInvoiceIds] = useState<Record<string,string>>({});
  const [quantityEdits,setQuantityEdits] = useState<Record<string,string>>({});
  const [priceEdits,setPriceEdits] = useState<Record<string,string>>({});
  const [busy,setBusy] = useState(false);
  const [customerPending,setCustomerPending] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const load = useCallback(async(signal?:AbortSignal)=>{
    try {
      const [result, invoiceResult]=await Promise.all([api<{orders:CustomerOrder[]}>(companyId,'/api/customer-orders',{signal}),api<{invoices:InvoiceOption[]}>(companyId,'/api/customer-orders/invoices',{signal})]);
      if(!signal?.aborted){setOrders(result.orders||[]);setInvoices(invoiceResult.invoices||[]);setError('');}
    }catch(e){if(!signal?.aborted)setError(e instanceof Error?e.message:'No se pudieron cargar los pedidos.');}
  },[companyId]);
  useEffect(()=>{const abort=new AbortController();void load(abort.signal);return()=>abort.abort();},[load]);
  const create = async () => {
    if(busy||customerPending)return;
    const manualLines=parseManualOrderLines(itemsText);
    if(manualLines.some(line=>!line)){setError('Corrige las cantidades de las líneas manuales.');return;}
    const items=[
      ...catalogLines.map(line=>({productId:line.id, name:line.name, sku:line.sku, quantity:line.quantity})),
      ...manualLines.filter((line):line is NonNullable<typeof line>=>line!==null),
    ];
    if(items.length>MAX_ORDER_LINES){setError('El pedido admite hasta 100 líneas de productos.');return;}
    if(!customer.name.trim()||!items.length){setError('Indica el nombre del supermercado y los productos con cantidades.');return;}
    setBusy(true);setError('');setNotice('');
    try{
      await api(companyId,'/api/customer-orders',{method:'POST',body:JSON.stringify({customerName:customer.name,customerDocument:customer.document,customerPhone:customer.phone,customerAddress:customer.address,branchName:customer.branch,branchAddress:customer.branchAddress,requestedDeliveryDate:deliveryDate||null,items,notes})});
      setCustomer(emptyOrderCustomer);setDeliveryDate('');setItemsText('');setCatalogLines([]);setNotes('');
      setNotice('Pedido registrado. Todavía no genera deuda ni descuenta inventario.');await load();
    }catch(e){setError(e instanceof Error?e.message:'No se pudo registrar el pedido.');}finally{setBusy(false);}
  };
  const transition = async(order:CustomerOrder,status:string)=>{
    setBusy(true);setError('');setNotice('');
    try{
      await api(companyId,`/api/customer-orders/${encodeURIComponent(order.id)}`,{method:'PATCH',body:JSON.stringify({status,invoiceSaleId:invoiceIds[order.id]||order.invoice_sale_id||undefined,items:parseOrderItems(order.items).map((item:OrderItem,index:number)=>({...item,approvedQuantity:Number(quantityEdits[`${order.id}-${index}-approved`]??item.approvedQuantity??item.quantity),deliveredQuantity:Number(quantityEdits[`${order.id}-${index}-delivered`]??item.deliveredQuantity??0),unitPrice:Number(priceEdits[`${order.id}-${index}`]??item.unitPrice??0)}))})});
      setNotice(`Pedido ${order.order_number}: ${statusLabel[status]||status}.`);await load();
    }catch(e){setError(e instanceof Error?e.message:'No se pudo actualizar el pedido.');}finally{setBusy(false);}
  };
  return <div className="mx-auto max-w-6xl space-y-5">
    <header className="rounded-2xl bg-gradient-to-r from-slate-900 to-indigo-900 p-6 text-white">
      <div className="flex items-center gap-3"><ClipboardList className="h-7 w-7"/><div><p className="text-xs font-bold uppercase tracking-widest text-indigo-200">{companyName} · Operación comercial</p><h1 className="text-2xl font-black">Créditos y Pedidos</h1></div></div>
      <p className="mt-2 text-sm text-indigo-100">Solicitudes de supermercados y sucursales, aprobación, preparación, despacho y vínculo con la factura.</p>
    </header>
    {error&&<div role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</div>}
    {notice&&<div role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="mb-4 flex items-center gap-2 font-bold"><Plus className="h-5 w-5 text-indigo-600"/> Registrar solicitud de pedido</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {canPick ? <OrderCustomerPicker companyId={companyId} name={customer.name} document={customer.document} selectedId={customer.selectedId} disabled={busy}
          onEdit={(field,value)=>setCustomer(old=>editOrderCustomerIdentity(old,field,value))}
          onSelect={detail=>setCustomer(old=>selectOrderCustomer(old,detail))} onSelectionPending={setCustomerPending}/> : <>
          <input value={customer.name} onChange={e=>setCustomer(old=>({...old,name:e.target.value}))} placeholder="Nombre del cliente" className="rounded-lg border p-3 text-sm"/>
          <input value={customer.document} onChange={e=>setCustomer(old=>({...old,document:e.target.value}))} placeholder="RIF / cédula" className="rounded-lg border p-3 text-sm"/>
        </>}
        <input value={customer.phone} onChange={e=>setCustomer(old=>({...old,phone:e.target.value}))} placeholder="Teléfono" className="rounded-lg border p-3 text-sm"/>
        <input value={customer.address} onChange={e=>setCustomer(old=>({...old,address:e.target.value}))} placeholder="Dirección principal del cliente" className="rounded-lg border p-3 text-sm"/>
        {!!customer.branches?.length && <label className="text-xs text-slate-600 sm:col-span-2">Sucursal guardada (opcional)
          <select value={customer.branches.find(branch=>branch.name===customer.branch&&branch.address===customer.branchAddress)?.id??''}
            onChange={e=>{
              const id=e.target.value;
              setCustomer(old=>{
                const branch=old.branches?.find(option=>option.id===id);
                return branch?{...old,branch:branch.name,branchAddress:branch.address}:{...old,branch:'',branchAddress:''};
              });
            }} className="mt-1 w-full rounded-lg border p-3 text-base">
            <option value="">Selecciona si la entrega es en una sucursal</option>
            {customer.branches.map(option=><option key={option.id} value={option.id}>{option.name} · {option.address}</option>)}
          </select>
        </label>}
        <input value={customer.branch} onChange={e=>setCustomer(old=>({...old,branch:e.target.value}))} placeholder="Nombre de sucursal / anaquel" className="rounded-lg border p-3 text-sm"/>
        <input value={customer.branchAddress} onChange={e=>setCustomer(old=>({...old,branchAddress:e.target.value}))} placeholder="Dirección de la sucursal" className="rounded-lg border p-3 text-sm"/>
        <label className="text-xs text-slate-600">Fecha solicitada de entrega<input type="date" value={deliveryDate} onChange={e=>setDeliveryDate(e.target.value)} className="mt-1 w-full rounded-lg border p-3 text-sm"/></label>
        <textarea value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Observaciones del pedido" className="rounded-lg border p-3 text-sm"/>
      </div>
      {canPick && <OrderProductsPicker companyId={companyId} lines={catalogLines} disabled={busy}
        onAdd={(product,quantity)=>{
          const next=addOrderProduct(catalogLines,product,quantity);
          if(!next)return false;
          setCatalogLines(next);return true;
        }}
        onQuantity={(id, quantity)=>setCatalogLines(old=>old.map(line=>line.id===id?{...line,quantity}:line))}
        onRemove={id=>setCatalogLines(old=>old.filter(line=>line.id!==id))}/>}
      <details open={canPick?undefined:true} className="mt-3 text-sm text-slate-600">
        <summary className="cursor-pointer">Agregar líneas manuales (opcional)</summary>
        <label className="mt-2 block text-xs">Un producto por línea, por ejemplo: Yogurt natural 1 kg x 12
          <textarea value={itemsText} disabled={busy} onChange={e=>setItemsText(e.target.value)} rows={3} className="mt-1 w-full rounded-lg border p-3 text-sm"/>
        </label>
      </details>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-slate-500">Crear pedido no reserva ni descuenta mercancía y no genera deuda.</p><button disabled={busy||customerPending} onClick={()=>void create()} className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">Registrar pedido</button></div>
    </section>
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex items-center justify-between"><h2 className="font-bold">Seguimiento de pedidos</h2><button onClick={()=>void load()} className="rounded-lg border p-2" aria-label="Actualizar"><RefreshCw className="h-4 w-4"/></button></div>
      <div className="space-y-3">
        {orders.map(order=>{
          const items=Array.isArray(order.items)?order.items:JSON.parse(order.items||'[]');
          return <article key={order.id} className="rounded-xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-bold">{order.order_number} · {order.customer_name}</p><p className="text-xs text-slate-500">{order.customer_document||'Sin RIF'} · {order.customer_phone||'Sin teléfono'}</p></div><span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold">{statusLabel[order.status]||order.status}</span></div>
            <div className="mt-2 grid gap-1 text-xs text-slate-600 sm:grid-cols-2"><p>Dirección cliente: {order.customer_address||'No indicada'}</p><p>Sucursal: {order.branch_name||'Principal'} · {order.branch_address||order.customer_address||'Sin dirección'}</p><p>Entrega solicitada: {order.requested_delivery_date?new Date(order.requested_delivery_date).toLocaleDateString():'Sin fecha'}</p><p>Factura: {order.invoice_sale_id||'Pendiente de vincular'}</p></div>
            <ul className="mt-3 space-y-2 text-sm">{items.map((item:OrderItem,i:number)=><li key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-2"><span className="min-w-32 flex-1">{item.name} · solicitado {item.quantity}</span>{["pending","approved"].includes(order.status)&&<label className="text-xs text-slate-500">Aprobar <input aria-label="Cantidad aprobada" type="number" min="0" max={item.quantity} value={quantityEdits[`${order.id}-${i}-approved`]??item.approvedQuantity??item.quantity} onChange={e=>setQuantityEdits(old=>({...old,[`${order.id}-${i}-approved`]:e.target.value}))} className="ml-1 w-20 rounded border p-1 text-sm"/></label>}{["preparing","partial"].includes(order.status)&&<label className="text-xs text-slate-500">Entregar <input aria-label="Cantidad entregada" type="number" min="0" max={item.approvedQuantity??item.quantity} value={quantityEdits[`${order.id}-${i}-delivered`]??item.deliveredQuantity??0} onChange={e=>setQuantityEdits(old=>({...old,[`${order.id}-${i}-delivered`]:e.target.value}))} className="ml-1 w-20 rounded border p-1 text-sm"/></label>}<span className="text-xs text-slate-500">Aprobado {item.approvedQuantity??item.quantity} · Entregado {item.deliveredQuantity??0}</span>{["pending","approved"].includes(order.status)&&<label className="text-xs text-slate-500">Precio unit. $ <input aria-label="Precio unitario aprobado" type="number" min="0" step="0.01" value={priceEdits[`${order.id}-${i}`]??item.unitPrice??0} onChange={e=>setPriceEdits(old=>({...old,[`${order.id}-${i}`]:e.target.value}))} className="ml-1 w-24 rounded border p-1 text-sm"/></label>}<span className="text-xs font-semibold">Subtotal ${(Number(priceEdits[`${order.id}-${i}`]??item.unitPrice??0)*Number(quantityEdits[`${order.id}-${i}-approved`]??item.approvedQuantity??item.quantity)).toFixed(2)}</span></li>)}</ul>
            {order.notes&&<p className="mt-2 text-xs text-slate-500">Nota: {order.notes}</p>}
            {order.status==='preparing'||order.status==='partial'?<div className="mt-3 flex flex-col gap-2 sm:flex-row"><select value={invoiceIds[order.id]??order.invoice_sale_id??''} onChange={e=>setInvoiceIds(old=>({...old,[order.id]:e.target.value}))} className="min-w-0 flex-1 rounded-lg border p-2 text-sm"><option value="">Vincular factura creada en Ventas…</option>{invoices.filter(invoice=>!order.customer_document||!invoice.cliente_rif||invoice.cliente_rif.replace(/[.\s-]/g,'').toUpperCase()===order.customer_document.replace(/[.\s-]/g,'').toUpperCase()).map(invoice=><option key={invoice.id} value={invoice.id}>{invoice.numero_factura} · {invoice.cliente_nombre} · ${Number(invoice.total_usd).toFixed(2)} · {invoice.condicion_pago}</option>)}</select><button disabled={busy} onClick={()=>void transition(order,'dispatched')} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-bold text-white"><Truck className="mr-1 inline h-4 w-4"/>Confirmar despacho</button><button disabled={busy} onClick={()=>void transition(order,'partial')} className="rounded-lg border border-amber-300 px-3 py-2 text-sm font-bold text-amber-800">Despacho parcial</button></div>:null}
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

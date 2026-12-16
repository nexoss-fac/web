import React from 'react';
import type {Sale} from '../../types';
import {invoicePageCss,type InvoicePrintSettings,type PaperKey} from '../../domain/invoicePrintLayout';

const cash=(n:number|undefined)=>Number(n||0).toLocaleString('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2});
export function SalePrintSheet({sale,settings}:{sale:Sale;settings:InvoicePrintSettings}){
 const b=settings.brand;
 return <article data-sale-print-sheet="" style={{fontFamily:'Arial, sans-serif',fontSize:'10pt',lineHeight:1.3,color:'#111827',background:'white',width:'100%',overflowWrap:'anywhere'}}>
  <header style={{display:'flex',justifyContent:'space-between',alignItems:'start',gap:'12px',borderBottom:'1px solid #111827',paddingBottom:'6px'}}>
   <div>{b.logoUrl&&<img src={b.logoUrl} alt="Logo de la empresa" referrerPolicy="no-referrer" style={{maxHeight:'45px',maxWidth:'120px',objectFit:'contain'}}/>}
    <div style={{fontWeight:700}}>{b.legalName||b.tradeName}</div>{b.tradeName&&b.legalName&&b.tradeName!==b.legalName&&<div>{b.tradeName}</div>}
    {b.taxId&&<div>RIF: {b.taxId}</div>}{b.address&&<div>{b.address}</div>}
   </div>
   <div style={{textAlign:'right',flexShrink:0}}><strong>Comprobante de venta</strong><div>Factura N.º {sale.numero_factura||sale.id}</div>
     <div>{new Date(sale.fecha).toLocaleDateString('es-VE',{timeZone:'America/Caracas'})}</div>
     {sale.estado==='anulada'&&<strong style={{color:'#991b1b'}}>ANULADA</strong>}
   </div>
  </header>
  <div style={{padding:'6px 0'}}><strong>Cliente:</strong> {[sale.cliente_nombre,sale.cliente_apellido].filter(Boolean).join(' ')||'Consumidor final'}
   {sale.cliente_rif&&<span> · {sale.cliente_rif}</span>}{sale.cliente_direccion&&<div>{sale.cliente_direccion}</div>}
  </div>
  <table style={{width:'100%',borderCollapse:'collapse'}}><thead><tr>
   <th style={{textAlign:'left'}}>Descripción</th><th>Cant.</th><th style={{textAlign:'right'}}>Unitario (US$)</th><th style={{textAlign:'right'}}>Importe (US$)</th>
  </tr></thead><tbody>{(sale.items||[]).map((it,i)=><tr key={i} style={{borderBottom:'1px solid #e2e8f0'}}>
   <td>{it.nombre_producto}{it.talla?' · '+it.talla:''}</td><td style={{textAlign:'center'}}>{it.cantidad}</td><td style={{textAlign:'right'}}>{cash(it.precio_unitario)}</td><td style={{textAlign:'right'}}>{cash(it.subtotal)}</td>
  </tr>)}</tbody></table>
  <section style={{textAlign:'right',paddingTop:'6px',breakInside:'avoid'}}>
   <div>Subtotal US$ {cash(sale.subtotal_usd)}</div>
   {Boolean(sale.descuento_usd)&&<div>Descuento US$ {cash(sale.descuento_usd)}</div>}
   {sale.aplica_iva&&<div>IVA ({sale.porcentaje_iva}%) US$ {cash(sale.iva_monto_usd)}</div>}
   <div><strong>Total US$ {cash(sale.total_usd)} · Bs {cash(sale.total_bs)}</strong></div>
   <div>Tasa Bs {Number(sale.tasa_cambio||0).toLocaleString('es-VE',{maximumFractionDigits:4})} por US$</div>
   <div>{sale.condicion_pago==='credito'?'Crédito':'Contado'}</div>
  </section>
  <small style={{display:'block',textAlign:'center'}}>Representación del comprobante registrado en NEXOSS.</small>
 </article>;
}
export function printSaleSheet(node:HTMLElement,settings:InvoicePrintSettings,paper:PaperKey):boolean{
 const win=window.open('','_blank','popup,width=900,height=720');if(!win)return false;
 win.opener=null;
 const d=win.document;d.title='Comprobante de venta';d.documentElement.lang='es';
 const style=d.createElement('style');
 style.textContent=invoicePageCss(paper,settings.layout)+' body{margin:0} thead{display:table-header-group} tr{break-inside:avoid} th,td{padding:3px 4px} th{border-bottom:1px solid #475569} @media screen{body{margin:20px}}';
 d.head.append(style);d.body.replaceChildren(d.importNode(node,true));
 const ready=Promise.all(Array.from(d.images).map(img=>img.decode().catch(()=>undefined)));
 void Promise.race([ready,new Promise(resolve=>window.setTimeout(resolve,2500))]).then(()=>{if(!win.closed){win.focus();win.print();}});
 return true;
}

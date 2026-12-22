import { creditTermLabel } from '../../domain/commercialDeliveryDate';
import React from 'react';
import type {Sale} from '../../types';
import {invoicePageCss,type InvoicePrintSettings,type PaperKey} from '../../domain/invoicePrintLayout';
import {InvoiceDocument} from './InvoiceDocument';

const cash=(n:number|undefined)=>Number(n||0).toLocaleString('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2});
export function SalePrintSheet({sale,settings,paper}:{sale:Sale;settings:InvoicePrintSettings;paper:PaperKey}){
 const condition=sale.condicion_pago==='credito'?creditTermLabel(sale.plazo_credito_dias):'Contado';
 return <InvoiceDocument brand={settings.brand} preprinted={settings.layout.margins[paper].hideCompanyHeader===true}
  title="Comprobante de venta" number={sale.numero_factura||sale.id} status={sale.estado==='anulada'?'ANULADA':undefined}
  date={new Date(sale.fecha).toLocaleDateString('es-VE',{timeZone:'America/Caracas'})}
  fields={[
   {label:'Cliente',value:[sale.cliente_nombre,sale.cliente_apellido].filter(Boolean).join(' ')||'Consumidor final',detail:sale.cliente_rif},
   {label:'Domicilio',value:sale.cliente_direccion||'No registrado'},
   {label:'Condición',value:condition},
  ]}
  lines={(sale.items||[]).map(it=>({quantity:String(it.cantidad),description:it.nombre_producto+(it.talla?' · '+it.talla:''),unit:cash(it.precio_unitario),total:cash(it.subtotal)}))}
  unitLabel="P. unitario (US$)" totalLabel="Importe (US$)"
  observations={[condition,'Tasa Bs '+Number(sale.tasa_cambio||0).toLocaleString('es-VE',{maximumFractionDigits:4})+' por US$']}
  totals={[
   {label:'Subtotal',value:'US$ '+cash(sale.subtotal_usd)},
   ...(sale.descuento_usd?[{label:'Descuento',value:'US$ '+cash(sale.descuento_usd)}]:[]),
   ...(sale.aplica_iva?[{label:'IVA ('+sale.porcentaje_iva+'%)',value:'US$ '+cash(sale.iva_monto_usd)}]:[]),
   {label:'Total',value:'US$ '+cash(sale.total_usd),primary:true},
   {label:'Total en bolívares',value:'Bs '+cash(sale.total_bs)},
  ]} disclaimer="Representación del comprobante registrado en NEXOSS."/>;
}
export function printSaleSheet(node:HTMLElement,settings:InvoicePrintSettings,paper:PaperKey):boolean{
 const win=window.open('','_blank','popup,width=900,height=720');if(!win)return false;
 win.opener=null;
 const d=win.document;d.title='Comprobante de venta';d.documentElement.lang='es';
 const style=d.createElement('style');
 style.textContent=invoicePageCss(paper,settings.layout)+' body{margin:0} @media screen{body{margin:20px}}';
 d.head.append(style);d.body.replaceChildren(d.importNode(node,true));
 const ready=Promise.all(Array.from(d.images).map(img=>img.decode().catch(()=>undefined)));
 void Promise.race([ready,new Promise(resolve=>window.setTimeout(resolve,2500))]).then(()=>{if(!win.closed){win.focus();win.print();}});
 return true;
}

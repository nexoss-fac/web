import React from 'react';
import type {InvoicePrintBrand} from '../../domain/invoicePrintLayout';

type Field={label:string;value:string;detail?:string};
type Line={quantity:string;description:string;unit:string;total:string};
type Total={label:string;value:string;primary?:boolean};
export type InvoiceDocumentProps={
 brand:Partial<InvoicePrintBrand>;preprinted:boolean;title:string;number:string;date?:string;status?:string;
 fields:Field[];lines:Line[];unitLabel:string;totalLabel:string;observations:string[];totals:Total[];disclaimer:string;
};

const css=`
.nx-invoice{--nx-doc-body:16px;--nx-doc-heading:18px;box-sizing:border-box;width:100%;font:var(--nx-doc-body)/1.28 Arial,sans-serif;overflow-wrap:anywhere;color:#152b56;background:#fff}
.nx-invoice *{box-sizing:border-box}
.nx-invoice p{margin:2px 0}
.nx-invoice .nx-doc-top{display:flex;justify-content:space-between;gap:4mm;border-bottom:1pt solid #2854a6;padding-bottom:3mm;break-after:avoid}
.nx-invoice .nx-doc-brand{display:flex;align-items:center;gap:3mm}
.nx-invoice .nx-doc-brand img{max-width:25mm;max-height:16mm;object-fit:contain}
.nx-invoice .nx-doc-number{text-align:right;margin-left:auto;flex-shrink:0;max-width:50%}
.nx-invoice .nx-doc-title{font-size:var(--nx-doc-heading);margin:0}
.nx-invoice .nx-doc-status{color:#991b1b}
.nx-invoice .nx-doc-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(29mm,1fr));gap:2mm;margin:3mm 0;padding:2.5mm;border:.5pt solid #c9d6ed;background:#f0f5fd;break-inside:avoid}
.nx-invoice .nx-doc-fields b,.nx-invoice .nx-doc-observations b{display:block;font-size:8pt;text-transform:uppercase}
.nx-invoice table{width:100%;border-collapse:collapse;border:.5pt solid #c9d6ed;table-layout:auto}
.nx-invoice thead{display:table-header-group;background:#f0f5fd;text-transform:uppercase;font-size:8pt}
.nx-invoice th,.nx-invoice td{border-bottom:.5pt solid #c9d6ed;padding:1.5mm 2mm;text-align:left}
.nx-invoice th:nth-child(n+3),.nx-invoice td:nth-child(n+3){text-align:right}
.nx-invoice tr{break-inside:avoid}
.nx-invoice .nx-doc-summaries{display:grid;grid-template-columns:3fr 2fr;gap:3mm;margin-top:3mm;break-inside:avoid}
.nx-invoice .nx-doc-observations,.nx-invoice .nx-doc-totals{padding:2.5mm;border:.5pt solid #c9d6ed}
.nx-invoice .nx-doc-observations{background:#f0f5fd}
.nx-invoice .nx-doc-total-row{display:flex;justify-content:space-between;gap:2mm;margin-bottom:1mm}
.nx-invoice .nx-doc-total-row strong{text-align:right}
.nx-invoice:not(.nx-invoice--preprinted) .nx-doc-primary{font-size:var(--nx-doc-heading)}
.nx-invoice .nx-doc-primary{border-top:.5pt solid #c9d6ed;padding-top:1mm;font-weight:bold}
.nx-invoice .nx-doc-footer{border-top:.5pt solid #c9d6ed;margin-top:3mm;padding-top:2mm;font-size:8pt;break-inside:avoid}
/* Preserve alignment with forms that already have a printed grid. */
.nx-invoice--preprinted{--nx-doc-body:10pt;--nx-doc-heading:14pt}
.nx-invoice--preprinted .nx-doc-top,.nx-invoice--preprinted .nx-doc-fields,.nx-invoice--preprinted table,.nx-invoice--preprinted th,.nx-invoice--preprinted td,.nx-invoice--preprinted .nx-doc-observations,.nx-invoice--preprinted .nx-doc-totals,.nx-invoice--preprinted .nx-doc-footer,.nx-invoice--preprinted .nx-doc-primary{background:transparent;border:0}
.nx-invoice--preprinted thead{background:transparent}
@media print{.nx-invoice{print-color-adjust:exact;-webkit-print-color-adjust:exact}}
`;
export function InvoiceDocument(p:InvoiceDocumentProps){
 const b=p.brand;
 return <article data-sale-print-sheet="" className={'nx-invoice'+(p.preprinted?' nx-invoice--preprinted':'')}>
  <style>{css}</style>
  <header className="nx-doc-top">
   {!p.preprinted&&<div className="nx-doc-brand">
    {b.logoUrl&&<img src={b.logoUrl} alt="Logo de la empresa" referrerPolicy="no-referrer"/>}
    <div><strong>{b.legalName||b.tradeName}</strong>
     {b.legalName&&b.tradeName&&b.legalName!==b.tradeName&&<p>{b.tradeName}</p>}
     {b.address&&<p>{b.address}</p>}{b.taxId&&<p>RIF: {b.taxId}</p>}
    </div>
   </div>}
   <div className="nx-doc-number">
    <h1 className="nx-doc-title">{p.title}</h1><strong>N.º {p.number}</strong>
    {p.date&&<p>{p.date}</p>}{p.status&&<strong className="nx-doc-status">{p.status}</strong>}
   </div>
  </header>
  <section aria-label="Datos del documento" className="nx-doc-fields">{p.fields.map(f=><div key={f.label}>
   <b>{f.label}</b><p>{f.value}</p>{f.detail&&<p>{f.detail}</p>}
  </div>)}</section>
  <table aria-label="Detalle del documento"><thead><tr><th>Cant.</th><th>Descripción</th><th>{p.unitLabel}</th><th>{p.totalLabel}</th></tr></thead>
   <tbody>{p.lines.map((l,i)=><tr key={i}><td>{l.quantity}</td><td>{l.description}</td><td>{l.unit}</td><td>{l.total}</td></tr>)}</tbody>
  </table>
  <div className="nx-doc-summaries">
   <section className="nx-doc-observations"><b>Pago y observaciones</b>{p.observations.map((o,i)=><p key={i}>{o}</p>)}</section>
   <section aria-label="Totales" className="nx-doc-totals">{p.totals.map(t=><div key={t.label} className={'nx-doc-total-row'+(t.primary?' nx-doc-primary':'')}><span>{t.label}</span><strong>{t.value}</strong></div>)}</section>
  </div>
  <footer className="nx-doc-footer">{p.disclaimer}</footer>
 </article>;
}

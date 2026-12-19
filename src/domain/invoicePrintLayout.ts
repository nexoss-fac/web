export const invoicePaper = {
  letter: {label:'Carta vertical',widthMm:215.9,heightMm:279.4},
  halfLetter: {label:'Media carta horizontal',widthMm:215.9,heightMm:139.7},
} as const;
export type PaperKey = keyof typeof invoicePaper;
export type InvoicePrintLayout = { selected:'current'|PaperKey; margins:Record<PaperKey,{top:number;bottom:number;hideCompanyHeader?:boolean}> };
export const defaultInvoicePrintLayout = ():InvoicePrintLayout=>({selected:'current',margins:{letter:{top:10,bottom:8},halfLetter:{top:10,bottom:8}}});
export function parseInvoicePrintLayout(value:unknown):InvoicePrintLayout|null{
 if(!value||typeof value!=='object')return null;
 const v=value as Partial<InvoicePrintLayout>;
 if(v.selected!=='current'&&v.selected!=='letter'&&v.selected!=='halfLetter')return null;
 const result=defaultInvoicePrintLayout();result.selected=v.selected;
 for(const key of ['letter','halfLetter'] as const){
  const m=v.margins?.[key];
  if(!m||!Number.isInteger(m.top)||!Number.isInteger(m.bottom)||m.top<5||m.top>30||m.bottom<5||m.bottom>30)return null;
  if(m.hideCompanyHeader!==undefined&&typeof m.hideCompanyHeader!=='boolean')return null;
  result.margins[key]={top:m.top,bottom:m.bottom,...(m.hideCompanyHeader===true?{hideCompanyHeader:true}:{})};
 }
 return result;
}

// Half-letter must fit the standard invoice without shrinking the requested type.
// Leave preprinted stock unchanged: its positions are tied to a physical form.
const halfLetterCompactPrint = `@media print {
  .nx-invoice:not(.nx-invoice--preprinted) .nx-doc-top { padding-bottom: 2mm; }
  .nx-invoice:not(.nx-invoice--preprinted) .nx-doc-fields { margin: 2mm 0; padding: 1.5mm 2mm; }
  .nx-invoice:not(.nx-invoice--preprinted) :is(th, td) { padding-block: 1mm; }
  .nx-invoice:not(.nx-invoice--preprinted) .nx-doc-summaries { margin-top: 2mm; }
  .nx-invoice:not(.nx-invoice--preprinted) :is(.nx-doc-observations, .nx-doc-totals) { padding: 1.5mm 2mm; }
  .nx-invoice:not(.nx-invoice--preprinted) .nx-doc-total-row { margin-bottom: .7mm; }
  .nx-invoice:not(.nx-invoice--preprinted) .nx-doc-footer { margin-top: 2mm; padding-top: 1mm; }
}`;
export const invoicePageCss=(paper:PaperKey,layout:InvoicePrintLayout)=>{
 const {widthMm,heightMm}=invoicePaper[paper],{top,bottom}=layout.margins[paper];
 const page = `@page { size: ${widthMm}mm ${heightMm}mm; margin: ${top}mm 10mm ${bottom}mm 10mm; }`;
 return paper === 'halfLetter' ? page + halfLetterCompactPrint : page;
};
export type InvoicePrintBrand={legalName:string;tradeName:string;taxId:string;address:string;logoUrl:string};
export type InvoicePrintSettings={companyId:string;layout:InvoicePrintLayout;brand:InvoicePrintBrand};

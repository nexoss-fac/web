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
export const invoicePageCss=(paper:PaperKey,layout:InvoicePrintLayout)=>{
 const {widthMm,heightMm}=invoicePaper[paper],{top,bottom}=layout.margins[paper];
 return `@page { size: ${widthMm}mm ${heightMm}mm; margin: ${top}mm 10mm ${bottom}mm 10mm; }`;
};
export type InvoicePrintBrand={legalName:string;tradeName:string;taxId:string;address:string;logoUrl:string};
export type InvoicePrintSettings={companyId:string;layout:InvoicePrintLayout;brand:InvoicePrintBrand};

import { creditTermLabel } from '../domain/commercialDeliveryDate.ts';
import { salePaymentLabel } from '../domain/saleBankTransfer.ts';
import type { Sale } from '../types';
import { invoiceImageName, MAX_INVOICE_SHARE_PAGES } from './invoiceShareImages.ts';

type SaleShareBrand = { name: string; rif: string; address: string; logo?: string; variantLabel?: string };
type Line = {text: string; emphasis?: boolean};

const money = new Intl.NumberFormat('es-VE', {minimumFractionDigits:2, maximumFractionDigits:2});
const dateInCaracas = new Intl.DateTimeFormat('es-VE', {dateStyle:'short', timeStyle:'short', timeZone:'America/Caracas'});
const amount = (value: number) => Number.isFinite(value) ? money.format(value) : 'No disponible';
const hasText = (value: string | undefined) => Boolean(value?.trim());

export function saleInvoiceLines(sale: Sale, brand: SaleShareBrand): Line[] {
  const date = new Date(sale.fecha);
  const customer = [sale.cliente_nombre,sale.cliente_apellido].filter(hasText).join(' ');
  const lines: Line[] = [
    {text:brand.name,emphasis:true},
    ...(hasText(brand.rif) ? [{text:`RIF: ${brand.rif}`}] : []),
    ...(hasText(brand.address) ? [{text:brand.address}] : []),
    {text:`Fecha: ${Number.isFinite(date.getTime()) ? dateInCaracas.format(date) : 'No disponible'}`},
    ...(sale.estado === 'anulada' ? [{text:'FACTURA ANULADA',emphasis:true}] : []),
    ...(hasText(customer) ? [{text:`Cliente: ${customer}`}] : []),
    ...(hasText(sale.cliente_rif) ? [{text:`Cédula/RIF del cliente: ${sale.cliente_rif}`}] : []),
    ...(hasText(sale.cliente_direccion) ? [{text:`Dirección: ${sale.cliente_direccion}`}] : []),
    ...(sale.condicion_pago === 'credito' ? [{text: sale.plazo_credito_dias === 7 ? `Condición: ${creditTermLabel(sale.plazo_credito_dias)}` : 'Condición: crédito'}] :
      sale.condicion_pago === 'contado' ? [{text:'Condición: contado'}] : []),
    {text:'Detalle',emphasis:true},
  ];
  (sale.items ?? []).forEach((item,index)=>{
    const variant = hasText(brand.variantLabel) && hasText(item.talla) ? ` · ${brand.variantLabel} ${item.talla}` : '';
    lines.push({text:`${index+1}. ${item.nombre_producto}${variant}`});
    lines.push({text:`   ${item.cantidad} × US$ ${amount(item.precio_unitario)}  =  US$ ${amount(item.subtotal)}`});
  });
  lines.push({text:`Subtotal: US$ ${amount(sale.subtotal_usd)}`});
  if (sale.descuento_usd>0) lines.push({text:`Descuento: −US$ ${amount(sale.descuento_usd)}`});
  if (sale.aplica_iva) {
    const rate = Number.isFinite(sale.porcentaje_iva) && sale.porcentaje_iva > 0 ? ` ${sale.porcentaje_iva}%` : '';
    lines.push({text:`IVA${rate}${sale.iva_incluido?' (incluido)':''}: US$ ${amount(sale.iva_monto_usd)}`});
  }
  lines.push({text:`Total: US$ ${amount(sale.total_usd)} · Bs ${amount(sale.total_bs)}`,emphasis:true});
  if (Number.isFinite(sale.tasa_cambio) && sale.tasa_cambio>0) {
    lines.push({text:`Tasa aplicada: ${amount(sale.tasa_cambio)} Bs/USD`});
  }
  if (sale.pagos?.length) {
    lines.push({text:'Formas de pago',emphasis:true});
    sale.pagos.forEach(pago=>lines.push({text:`${salePaymentLabel(pago)}: ${pago.moneda === 'Bs' ? 'Bs' : 'US$'} ${amount(pago.monto)}`}));
  }
  lines.push({text:'Imagen de la factura registrada en NEXOSS. No sustituye el original fiscal.'});
  return lines;
}

export function wrapInvoiceText(text: string, fits: (candidate: string)=>boolean) {
  const lines:string[] = [];
  let current = '';
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    if (fits(current ? `${current} ${word}` : word)) {
      current = current ? `${current} ${word}` : word;
      continue;
    }
    if (current) lines.push(current);
    current = '';
    for (const character of word) {
      if (current && !fits(current + character)) {
        lines.push(current);
        current = '';
      }
      current += character;
    }
  }
  if (current) lines.push(current);
  return lines;
}

async function localLogo(source?: string): Promise<HTMLImageElement | null> {
  if (!source || source.length>1_500_000 || !/^data:image\/(png|jpeg|webp);base64,/i.test(source)) return null;
  const image = new Image();
  image.src = source;
  try {
    await image.decode();
    if (image.naturalWidth<1 || image.naturalHeight<1) return null;
    return image;
  } catch { return null; }
}

export async function renderSaleInvoiceImages(sale: Sale, brand: SaleShareBrand): Promise<File[]> {
  if (!hasText(sale.numero_factura) || !hasText(brand.name)) {
    throw new Error('No se pudo identificar la empresa emisora o el número de factura.');
  }
  const logo = await localLogo(brand.logo);
  const canvas = document.createElement('canvas');
  const width = 960;
  canvas.width = width;
  const ctx = canvas.getContext('2d',{alpha:false});
  if (!ctx) throw new Error('No se pudo preparar la imagen de la factura.');
  const normal = '26px Arial, sans-serif';
  const bold = 'bold 28px Arial, sans-serif';
  const margin = 44;
  const maxText = width-2*margin;
  const rows = saleInvoiceLines(sale,brand).flatMap(line => {
    ctx.font = line.emphasis ? bold : normal;
    return wrapInvoiceText(line.text, candidate => ctx.measureText(candidate).width <= maxText)
      .map(text=>({...line,text}));
  });
  ctx.font=bold;
  const headerLines=wrapInvoiceText(`Copia digital · Factura N.º ${sale.numero_factura}`,text=>ctx.measureText(text).width<=maxText);
  const rowHeight=39;
  const rowsPerPage=31;
  const numPages=Math.ceil(rows.length/rowsPerPage);
  if (numPages>MAX_INVOICE_SHARE_PAGES) throw new Error('La factura es demasiado larga para compartirla completa como imagen.');
  const files: File[] = [];
  try {
    for (let page=0;page<numPages;page++) {
      const visible=rows.slice(page*rowsPerPage,(page+1)*rowsPerPage);
      const logoSpace=logo ? 88 : 0;
      const headerHeight=68+headerLines.length*rowHeight+logoSpace;
      canvas.height=headerHeight+visible.length*rowHeight+70;
      ctx.fillStyle='#ffffff';
      ctx.fillRect(0,0,width,canvas.height);
      ctx.fillStyle='#eef2ff';
      ctx.fillRect(0,0,width,headerHeight-12);
      ctx.textBaseline='top';
      let y=34;
      if (logo) {
        const scale=Math.min(190/logo.naturalWidth,66/logo.naturalHeight);
        ctx.drawImage(logo,margin,y,logo.naturalWidth*scale,logo.naturalHeight*scale);
        y+=logoSpace;
      }
      ctx.font=bold;
      ctx.fillStyle='#1e293b';
      for (const title of headerLines) {
        ctx.fillText(title,margin,y);
        y+=rowHeight;
      }
      y=headerHeight;
      for (const line of visible) {
        ctx.font=line.emphasis ? bold : normal;
        ctx.fillText(line.text,margin,y);
        y+=rowHeight;
      }
      ctx.font=normal;
      ctx.fillText(`Página ${page+1} de ${numPages}`,margin,y+21);
      const data=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'));
      if (!data) throw new Error('No se pudo generar la imagen de la factura.');
      files.push(new File([data],invoiceImageName(`factura-${sale.numero_factura}`,'png',numPages>1?page+1:undefined),{type:'image/png'}));
    }
    return files;
  } finally { canvas.width=canvas.height=0; }
}

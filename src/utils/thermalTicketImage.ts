import { invoiceImageName } from './invoiceShareImages.ts';

// Capture the displayed ticket, not the dialog, and keep all customer data on-device.
const copyProperties = [
  'display', 'position', 'inset', 'box-sizing', 'width', 'min-width', 'max-width',
  'padding', 'margin', 'font-family', 'font-size', 'font-weight', 'font-style',
  'line-height', 'letter-spacing', 'color', 'text-align', 'vertical-align',
  'text-transform', 'white-space', 'overflow-wrap', 'word-break', 'text-overflow',
  'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis',
  'justify-content', 'align-items', 'align-self', 'row-gap', 'column-gap',
  'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius',
  'background-color', 'background-size', 'background-repeat', 'opacity',
  'height', 'min-height', 'max-height', 'object-fit', 'fill', 'stroke',
] as const;
const rasterData = /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=\s]+$/i;

function copyTicket(source: Element): Element | null {
  if (source.matches('button,input,textarea,select,script,style,a,[data-ticket-internal]')) return null;
  const computed = getComputedStyle(source);
  if (computed.display === 'none' || computed.visibility === 'hidden') return null;
  const clone = source.cloneNode(false) as HTMLElement;
  for (const attribute of Array.from(clone.attributes)) {
    if (/^on/i.test(attribute.name) || /^(id|class|style|href|xlink:href|srcset|src)$/i.test(attribute.name)) {
      clone.removeAttribute(attribute.name);
    }
  }
  if (source instanceof HTMLImageElement) {
    if (!rasterData.test(source.src) || source.src.length > 1_500_000 || !source.complete || !source.naturalWidth) return null;
    clone.setAttribute('src', source.src);
  }
  for (const property of copyProperties) {
    const value = computed.getPropertyValue(property);
    if (value && !/url\s*\(/i.test(value)) clone.style.setProperty(property, value);
  }
  if (source.matches('.thermal-sawtooth-top,.thermal-sawtooth-bottom')) {
    clone.style.backgroundImage = computed.backgroundImage;
  }
  // Barcode SVG elements retain their dimensions and geometry from attributes.
  for (const node of Array.from(source.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) clone.append(document.createTextNode(node.textContent || ''));
    if (node instanceof Element) {
      const child = copyTicket(node);
      if (child) clone.append(child);
    }
  }
  return clone;
}

export async function renderThermalTicketImage(ticket: HTMLElement, invoiceNumber: string): Promise<File[]> {
  const width = Math.ceil(ticket.getBoundingClientRect().width);
  const height = Math.ceil(Math.max(ticket.getBoundingClientRect().height, ticket.scrollHeight));
  const footer = 27;
  const scale = 3;
  const fullHeight = height + footer;
  if (width < 100 || height < 40 || width * fullHeight * scale * scale > 12_000_000 || fullHeight * scale > 8192) {
    throw new Error('No se pudo generar el ticket completo como una sola imagen.');
  }
  const clone = copyTicket(ticket) as HTMLElement | null;
  if (!clone) throw new Error('No se pudo leer el ticket de esta factura.');
  Object.assign(clone.style, {width:`${width}px`,minWidth:'0',maxWidth:'none',height:'auto',
    minHeight:`${height}px`,maxHeight:'none',margin:'0',position:'static',overflow:'visible'});
  const wrapper = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  Object.assign(wrapper.style,{width:`${width}px`,height:`${height}px`,overflow:'hidden',
    background:getComputedStyle(ticket).backgroundColor});
  wrapper.append(clone);

  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('width',String(width)); svg.setAttribute('height',String(height));
  const foreignObject = document.createElementNS(svg.namespaceURI,'foreignObject');
  foreignObject.setAttribute('width',String(width)); foreignObject.setAttribute('height',String(height));
  foreignObject.append(wrapper); svg.append(foreignObject);
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  try { await image.decode(); }
  catch { throw new Error('Este navegador no pudo convertir el ticket. No se compartió ningún texto en su lugar.'); }
  const canvas = document.createElement('canvas');
  canvas.width = width * scale; canvas.height = fullHeight * scale;
  const context = canvas.getContext('2d',{alpha:false});
  if (!context) throw new Error('No se pudo preparar el ticket para compartir.');
  try {
    context.scale(scale,scale);
    context.fillStyle = getComputedStyle(ticket).backgroundColor;
    context.fillRect(0,0,width,fullHeight);
    context.drawImage(image,0,0);
    // Some browsers decode foreignObject but rasterize it as transparent.
    // Reject instead of offering a blank invoice with only the footer.
    const probe = document.createElement('canvas');
    probe.width = 48; probe.height = 96;
    const check = probe.getContext('2d');
    if (!check) throw new Error('No se pudo verificar la imagen del ticket.');
    check.drawImage(canvas,0,0,canvas.width,height*scale,0,0,probe.width,probe.height);
    const pixels = check.getImageData(0,0,probe.width,probe.height).data;
    let ink = 0;
    for (let i=0;i<pixels.length;i+=4) if (Math.max(pixels[i],pixels[i+1],pixels[i+2])<130) ++ink;
    if (ink < 8) throw new Error('Este navegador no dibujó el ticket completo. No se generó una imagen en blanco.');
    context.fillStyle='#44403c'; context.font='9px sans-serif'; context.textAlign='center';
    context.fillText('Copia digital · No sustituye el original fiscal',width/2,height+16);
    const blob = await new Promise<Blob | null>((resolve)=>canvas.toBlob(resolve,'image/png'));
    if (!blob) throw new Error('No se pudo guardar la imagen del ticket.');
    return [new File([blob],invoiceImageName(`factura-${invoiceNumber}`,'png'),{type:'image/png'})];
  } finally { canvas.width=canvas.height=0; }
}

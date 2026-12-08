export const MAX_INVOICE_SHARE_PAGES = 8;
export const MAX_INVOICE_SHARE_BYTES = 18 * 1024 * 1024;
export const isShareableInvoiceFile = (file: Pick<File, 'type' | 'size'>) =>
  file.size > 0 && file.size <= MAX_INVOICE_SHARE_BYTES &&
  /^(application\/pdf|image\/(jpeg|png|webp))$/i.test(file.type);

export function invoiceImageName(stem: string, extension: string, page?: number) {
  const name = stem.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_-]+/gi, '-')
    .replace(/^-+|-+$/g, '').slice(0, 75) || 'factura';
  return name + (page === undefined ? '' : '-pagina-' + page) + '.' + extension;
}

/** Convert in the browser only; never upload an image or copy fiscal fields into the message. */
export async function prepareInvoiceShareImages(source: Blob, stem: string): Promise<File[]> {
  if (!isShareableInvoiceFile(source)) throw new Error('Usa una factura JPG, PNG, WebP o PDF de hasta 18 MB.');
  const type = source.type.toLowerCase();
  if (type !== 'application/pdf') {
    const ext = type === 'image/jpeg' ? 'jpg' : type.slice(6);
    return [new File([source], invoiceImageName(stem, ext), {type})];
  }
  const [pdfjs, {default:workerSrc}] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  const task = pdfjs.getDocument({data: new Uint8Array(await source.arrayBuffer()),
    useWasm:false,useWorkerFetch:false,enableXfa:false,stopAtErrors:true,maxImageSize:36_000_000});
  try {
    const pdf = await task.promise;
    if (!pdf.numPages || pdf.numPages > MAX_INVOICE_SHARE_PAGES) {
      throw new Error('Se pueden convertir hasta 8 páginas. La factura no se compartió parcialmente.');
    }
    const output: File[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const base = page.getViewport({scale:1});
      const viewport = page.getViewport({scale:Math.min(2.5,2600/Math.max(base.width,base.height))});
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      try {
        await page.render({canvas, viewport, background:'#fff'}).promise;
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve,'image/png'));
        if (!blob) throw new Error('No se pudo preparar la imagen de la factura.');
        output.push(new File([blob], invoiceImageName(stem,'png',pdf.numPages > 1 ? number : undefined), {type:'image/png'}));
      } finally {
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    }
    return output;
  } finally { await task.destroy(); }
}

export function supportsInvoiceFileShare(files: File[], device: Pick<Navigator, 'canShare' | 'share'>) {
  if (!files.length || typeof device.share !== 'function' || typeof device.canShare !== 'function') return false;
  try { return device.canShare({files}); } catch { return false; }
}

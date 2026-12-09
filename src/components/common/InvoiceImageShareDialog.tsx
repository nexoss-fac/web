import {useEffect, useRef, useState} from 'react';
import {supportsInvoiceFileShare} from '../../utils/invoiceShareImages';

export type InvoiceImageShare = {files: File[]; message: string; filesOnly?: boolean};

export function InvoiceImageShareDialog({value, onClose}: {value:InvoiceImageShare; onClose:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = dialog.current;
    if (modal && !modal.open) modal.showModal();
    return () => { if (modal?.open) modal.close(); };
  }, []);
  const [message,setMessage] = useState(value.message);
  const [media,setMedia] = useState<{url:string;name:string}[]>([]);
  const [notice,setNotice] = useState('');
  const [busy,setBusy] = useState(false);
  useEffect(() => {
    const previews = value.files.map(file=>({url:URL.createObjectURL(file),name:file.name}));
    setMedia(previews);
    return () => previews.forEach(preview=>URL.revokeObjectURL(preview.url));
  }, [value]);

  const canShare = supportsInvoiceFileShare(value.files,navigator);
  const share = async () => {
    setNotice('');
    setBusy(true);
    try {
      // Some WhatsApp versions discard the file when both text and files are shared.
      await navigator.share(value.filesOnly ? {files:value.files} : {files:value.files,text:message.trim()});
      setNotice(value.filesOnly ? 'En WhatsApp, verifica que la imagen esté adjunta antes de enviar.'
        : 'Revisa en WhatsApp que estén las imágenes y el mensaje antes de enviar.');
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) {
        setNotice('No se pudo abrir el panel de compartir. Descarga las imágenes y adjúntalas en WhatsApp.');
      }
    } finally { setBusy(false); }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.trim());
      setNotice('Mensaje copiado.');
    } catch { setNotice('Puedes seleccionar y copiar el mensaje directamente.'); }
  };
  return (
    <dialog ref={dialog} onCancel={event=>{event.preventDefault();onClose();}}
      className="m-auto w-[calc(100%-1.5rem)] max-w-lg max-h-[90vh] overflow-auto rounded-xl bg-white p-5 shadow-xl backdrop:bg-slate-950/60"
      aria-label="Compartir factura como imagen">
        <div className="flex justify-between items-center gap-2">
          <h3 className="font-bold">Compartir factura como imagen</h3>
          <button type="button" onClick={onClose} aria-label="Cerrar">Cerrar</button>
        </div>
        <label className="block text-sm mt-3">Mensaje
          <textarea className="mt-1 w-full rounded border p-2" rows={2} maxLength={350} value={message}
            onChange={event=>setMessage(event.target.value)} />
        </label>
        {media.length > 0 && <figure className="my-3 rounded border bg-slate-50 p-2">
          <img src={media[0].url} alt="Vista previa de la primera página de la factura" className="mx-auto max-h-40 max-w-full object-contain" />
          {media.length > 1 && <figcaption className="text-center text-xs">1 de {media.length} páginas. Se adjuntan todas.</figcaption>}
        </figure>}
        <div className="flex flex-wrap gap-2 mt-3">
          {media.map((item,i)=><a key={item.url} href={item.url} download={item.name} className="rounded border px-2 py-1 text-sm">
            Descargar {media.length>1 ? 'página '+(i+1) : 'imagen'}
          </a>)}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {canShare && <button type="button" disabled={busy} onClick={()=>void share()}
            className="rounded bg-emerald-700 px-3 py-2 text-white">Compartir y elegir WhatsApp</button>}
          <button type="button" onClick={()=>void copy()} className="rounded border px-3 py-2">Copiar mensaje</button>
          {!canShare && <a href="https://web.whatsapp.com/" target="_blank" rel="noopener noreferrer"
            className="rounded border px-3 py-2">Abrir WhatsApp Web</a>}
        </div>
        <p className="mt-2 text-xs text-slate-600">{canShare
          ? value.filesOnly
            ? 'Se adjunta la imagen. Si quieres agregar el mensaje, cópialo y pégalo como descripción en WhatsApp.'
            : 'Elige WhatsApp y verifica el destinatario. Si el mensaje no aparece, usa «Copiar mensaje».'
          : 'Descarga las imágenes, adjúntalas en el chat correcto y pega el mensaje.'}</p>
        {notice && <p role="status" className="mt-2 text-sm">{notice}</p>}
    </dialog>
  );
}

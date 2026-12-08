import React,{useEffect,useState} from 'react';
import { deliveryProofFilename, type DeliveryProof } from '../../domain/orderDeliveryProof';

import { deliveryProofSelectionError, prepareDeliveryProof } from './prepareDeliveryProof';

const endpoint=(orderId:string)=>`/api/customer-orders/${encodeURIComponent(orderId)}/delivery-proofs`;
async function readJson<T>(response:Response):Promise<T>{
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||'No se pudo acceder al comprobante.');
  return data as T;
}
export async function uploadOrderDeliveryProof(companyId:string,orderId:string,invoiceId:string,file:File,signal?:AbortSignal){
  const prepared=await prepareDeliveryProof(file);
  signal?.throwIfAborted();
  return readJson<{proof:DeliveryProof;duplicate?:boolean}>(await fetch(endpoint(orderId),{
    method:'POST',signal,cache:'no-store',body:prepared,headers:{'X-Company-Id':companyId,
      'Content-Type':'application/octet-stream','X-Nexoss-Delivery-Invoice':invoiceId},
  }));
}

export function OrderDeliveryProofPanel({companyId,orderId,file,onFile,canSave,onSave,busy,revision}:{
  companyId:string;orderId:string;file?:File;onFile:(value?:File)=>void;
  canSave:boolean;onSave:()=>void;busy:boolean;revision:number;
}){
 const [expanded,setExpanded]=useState(false);
 const [offset,setOffset]=useState(0);
 const [next,setNext]=useState<number|null>(null);
 const [proofs,setProofs]=useState<DeliveryProof[]|null>(null);
 const [listError,setListError]=useState('');
 const [fileError,setFileError]=useState('');
 const [downloadBusy,setDownloadBusy]=useState(false);
 const scope=React.useRef<AbortController|null>(null);
 useEffect(()=>{const c=new AbortController();scope.current=c;return()=>c.abort();},[companyId,orderId]);
 useEffect(()=>{setOffset(0);},[revision]);
 useEffect(()=>{
  if(!expanded)return;
  const controller=new AbortController();
  setProofs(null);setListError('');setNext(null);
  void fetch(endpoint(orderId)+`?offset=${offset}`,{cache:'no-store',signal:controller.signal,headers:{'X-Company-Id':companyId}})
   .then(readJson<{proofs:DeliveryProof[];nextOffset:number|null}>).then(data=>{
    if(!controller.signal.aborted){setProofs(data.proofs);setNext(data.nextOffset);}
   }).catch(error=>{if(!controller.signal.aborted)setListError(error.message);});
  return()=>controller.abort();
 },[companyId,orderId,expanded,offset,revision]);
 async function download(proof:DeliveryProof){
  const signal=scope.current?.signal;
  if(!signal||signal.aborted||downloadBusy)return;
  setDownloadBusy(true);setListError('');
  try{
   const response=await fetch(endpoint(orderId)+`/${encodeURIComponent(proof.id)}/file`,{signal,cache:'no-store',headers:{'X-Company-Id':companyId}});
   if(!response.ok)await readJson(response);
   const blob=await response.blob();if(signal.aborted)return;
   const url=URL.createObjectURL(blob);
   const a=document.createElement('a');a.href=url;a.download=deliveryProofFilename(proof);
   document.body.appendChild(a);a.click();a.remove();
   window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
  }catch(error){if(!signal.aborted)setListError(error instanceof Error?error.message:'No se pudo descargar el comprobante.');}
  finally{if(!signal.aborted)setDownloadBusy(false);}
 }
 return <div className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
  <button type="button" className="font-bold text-indigo-700" aria-expanded={expanded} onClick={()=>setExpanded(old=>!old)}>Adjuntar o ver comprobante de entrega</button>
  {expanded&&<>
   <p className="text-xs text-slate-600">Guarda una foto de la factura firmada o sellada, o un PDF. Las fotos se reducen si conservan la calidad; el PDF se descarga intacto. Adjuntar no registra pagos ni modifica el despacho.</p>
   <label className="block text-xs font-semibold">JPG o PNG (hasta 12 MB) · PDF (hasta 5 MB)
    <input type="file" className="mt-1 block w-full min-w-0 text-xs" disabled={busy} accept="image/jpeg,image/png,application/pdf,.jpg,.jpeg,.png,.pdf"
     onChange={event=>{
      const selected=event.currentTarget.files?.[0];event.currentTarget.value='';if(!selected)return;
      const reason=deliveryProofSelectionError(selected);
      if(reason){setFileError(reason);return;}
      setFileError('');onFile(selected);
     }}/>
   </label>
   {fileError&&<p role="alert" className="text-xs text-rose-700">{fileError}</p>}
   {file&&<div className="flex flex-wrap items-center gap-2">
    <strong className="max-w-full break-all text-xs">{file.name}</strong>
    {canSave?<button type="button" disabled={busy} onClick={onSave} className="rounded border bg-white px-2 py-1 text-xs font-semibold">Guardar comprobante</button>
     :<span className="text-xs text-slate-600">Se guardará para la factura vinculada al confirmar el despacho.</span>}
    <button type="button" disabled={busy} onClick={()=>onFile(undefined)} className="px-2 py-1 text-xs underline">Quitar selección</button>
   </div>}
   {listError&&<p role="alert" className="text-xs text-rose-700">{listError}</p>}
   {!listError&&proofs===null&&<p role="status" className="text-xs">Cargando comprobantes…</p>}
   {proofs?.length===0&&<p className="text-xs text-slate-600">Aún no hay comprobantes adjuntos.</p>}
   {!!proofs?.length&&<ul className="divide-y border-t">{proofs.map(proof=><li key={proof.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
    <span className="text-xs">Factura {proof.invoiceNumber} · {new Date(proof.uploadedAt).toLocaleDateString('es-VE',{timeZone:'America/Caracas'})} · {Math.ceil(proof.sizeBytes/1024)} KB{proof.storedSizeBytes<proof.sizeBytes&&<> · guardado en {Math.ceil(proof.storedSizeBytes/1024)} KB</>}</span>
    <button type="button" disabled={downloadBusy} className="text-xs font-semibold text-indigo-700" onClick={()=>void download(proof)}>Descargar comprobante</button>
   </li>)}</ul>}
   {(offset>0||next!==null)&&<nav aria-label="Páginas de comprobantes" className="flex gap-2">
    {offset>0&&<button type="button" className="text-xs underline" onClick={()=>setOffset(n=>Math.max(0,n-20))}>Anterior</button>}
    {next!==null&&<button type="button" className="text-xs underline" onClick={()=>setOffset(next)}>Siguiente</button>}
   </nav>}
  </>}
 </div>;
}

import {useEffect,useRef,useState} from 'react';
import {Paperclip,Send,X} from 'lucide-react';
import {CollectionPaymentReceipt} from './CollectionPaymentReceipt';
import {findLexxInvoices,parseLexxPayment,type LexxInvoice,type LexxPaymentDraft} from './lexxPaymentDraft';
import {readPaymentReceiptText,vatReceiptFileKind} from './readVatReceipt';

import {lookupLexxCredit,type LexxMode} from './lexxCreditLookup';
import {LexxGmailInbox,type GmailCallback} from './LexxGmailInbox';

const money=(n:number,currency='USD')=>new Intl.NumberFormat('es-VE',{style:'currency',currency}).format(n);
export function LexxCollectionsDialog({companyId,companyName,mode='fitgurt',visible=true,gmailCallback,onOpenLedger,onClose}:{companyId:string;companyName:string;mode?:LexxMode;visible?:boolean;gmailCallback?:GmailCallback|null;onOpenLedger?:(cashea?:boolean)=>void;onClose:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null),upload=useRef<HTMLInputElement>(null);
  const active=useRef<AbortController|null>(null),running=useRef(false);
  const [text,setText]=useState('');
  const [file,setFile]=useState<File|null>(null);
  const [entries,setEntries]=useState<{who:'Tú'|'Lexx';message:string}[]>([]);
  const [matches,setMatches]=useState<LexxInvoice[]>([]);
  const [selected,setSelected]=useState<LexxInvoice|null>(null);
  const [proof,setProof]=useState<{file:File;draft:LexxPaymentDraft}|null>(null);
  const [busy,setBusy]=useState(false);
  const [cashea,setCashea]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    const element=dialog.current;
    if(visible&&!element?.open)element?.showModal();
    if(!visible&&element?.open)element.close();
  },[visible]);
  useEffect(()=>()=>active.current?.abort(),[]);
  const say=(message:string)=>setEntries(rows=>[...rows.slice(-17),{who:'Lexx',message}]);
  const choose=(invoice:LexxInvoice)=>{
    setSelected(invoice);setMatches([]);
    say(invoice.invoice_number+' · '+invoice.client_name+'. Abonado: '+money(invoice.paid,invoice.currency)+
      (invoice.retained?' · Retención: '+money(invoice.retained,invoice.currency):'')+' · Saldo: '+money(invoice.balance,invoice.currency)+'.');
  };
  async function send(e:React.FormEvent){
    e.preventDefault();
    if(running.current||(!text.trim()&&!file))return;
    const prompt=text.trim(), attachment=file, previousSale=selected;
    running.current=true;const ctrl=new AbortController();active.current=ctrl;
    setEntries(rows=>[...rows.slice(-17),{who:'Tú',message:[prompt,attachment?.name].filter(Boolean).join(' · ')}]);
    setText('');setError('');setCashea(false);setMatches([]);setSelected(null);setProof(null);setBusy(true);
    try{
      if(mode==='makd'&&/\bcashea\b/i.test(prompt)){
        setCashea(true);say('Cashea se concilia por cuota y depósito. No voy a registrarlo como abono normal ni a marcar la factura pagada. Abre Conciliación para revisar la referencia.');return;
      }
      if(mode!=='fitgurt'){
        const rows=await lookupLexxCredit(companyId,mode,prompt,ctrl.signal);
        if(ctrl.signal.aborted)return;
        if(rows.length===1)choose(rows[0]);
        else if(rows.length>1){setMatches(rows.slice(0,12));say('Encontré varias cuentas. Elige la que quieres revisar.');}
        else {say('No encontré esa cuenta. Escribe el número de factura o el nombre que figura en ella. Si es Cashea, indícalo expresamente.');}
        return;
      }
      const response=await fetch('/api/collections/tasks',{headers:{'X-Company-Id':companyId},cache:'no-store',signal:ctrl.signal});
      if(!response.ok)throw Error('No pude consultar Cobranza. Revisa tu acceso e inténtalo de nuevo.');
      const {tasks}=await response.json() as {tasks?:LexxInvoice[]};
      const invoices=Array.isArray(tasks)?tasks:[];
      let draft:LexxPaymentDraft|undefined;
      if(attachment){
        try{draft=parseLexxPayment(await readPaymentReceiptText(attachment));}
        catch{ /* Missing fields are left blank for the user to verify. */ }
        if(ctrl.signal.aborted)return;
        if(draft?.retention){
          setProof(null);say('Parece una retención de IVA, no un pago bancario. Usa Retención de IVA en la factura. No registré ningún abono.');return;
        }
        setProof({file:attachment,draft:draft||{retention:false,ambiguous:false}});
        if(draft?.ambiguous)say('El comprobante tiene varias partidas o valores posibles. Indica solo el importe que corresponde a la factura.');
        else if(draft?.day||draft?.ref||draft?.amount)say('Pasé al borrador los datos que pude leer. Comprueba monto, fecha, referencia y tasa antes de confirmar.');
        else say('No encontré valores inequívocos. Completa los datos usando el comprobante original.');
      }
      const requested=findLexxInvoices(prompt,invoices);
      const fromDocument=draft?.invoice?findLexxInvoices(draft.invoice,invoices):[];
      if(draft?.invoice&&requested.length&&!requested.some(x=>fromDocument.some(y=>y.sale_id===x.sale_id))){
        setProof(null);say('La factura que pediste no coincide con la que figura en el comprobante. No preparé ningún abono.');return;
      }
      const found=requested.length?requested:fromDocument;
      if(draft?.invoice&&found.length===0){
        setProof(null);say('El comprobante dice '+draft.invoice+', pero no encontré ese número en Cobranza. No preparé ningún abono.');return;
      }
      const current=previousSale?invoices.find(x=>x.sale_id===previousSale.sale_id):undefined;
      if(found.length===1){choose(found[0]);return;}
      if(found.length>1){setMatches(found.slice(0,12));say('Encontré varias facturas. Elige cuál quieres revisar, o escribe el número completo.');return;}
      if(current && attachment && (!prompt||/^(?:adjunta|sube|aplica|registra) (?:este |el )?(?:pago|comprobante|recibo)[.!]?$/i.test(prompt))){
        choose(current);return;
      }
      
      say(prompt?'No encontré una factura en Cobranza con esa búsqueda. Prueba con su número exacto o el nombre del cliente.':'Escribe el número de la factura o el nombre del cliente para revisar dónde corresponde este comprobante.');
    }catch(err){
      if(!ctrl.signal.aborted)setError(err instanceof Error?err.message:'No pude completar la consulta.');
    }finally{
      running.current=false; if(!ctrl.signal.aborted)setBusy(false);
    }
  }
  return <dialog ref={dialog} onCancel={onClose} aria-label="Conversación de cobranza con Lexx"
    className="m-auto max-h-[88dvh] w-[calc(100%-1rem)] max-w-xl overflow-hidden rounded-2xl bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/50">
    <div className="flex max-h-[88dvh] flex-col">
      <header className="flex items-center justify-between border-b p-4">
        <div><h2 className="font-bold">Habla con Lexx</h2><p className="text-sm text-slate-600">{companyName} · {mode==='clinic'?'Facturación clínica':'Cobranza'}</p></div>
        <button type="button" aria-label="Cerrar conversación" className="rounded-lg border p-2" onClick={onClose}><X size={18}/></button>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        <div aria-live="polite" className="space-y-2">
          <p className="rounded-xl bg-slate-100 p-3 text-sm">{mode==='fitgurt'?'Escríbeme «Busca la factura MK-000104» o adjunta un comprobante. Te diré qué encontré y no registraré el abono sin tu confirmación.':'Escríbeme el número de factura o el nombre del cliente. Consulto el saldo de esta empresa y te llevo al módulo donde se gestiona.'}</p>
          {entries.map((entry,i)=><p key={i} className={'break-words rounded-xl p-3 text-sm '+(entry.who==='Tú'?'ml-6 bg-cyan-50':'mr-6 bg-slate-100')}><strong>{entry.who}: </strong>{entry.message}</p>)}
        </div>
        <LexxGmailInbox companyId={companyId} callback={gmailCallback} onAttach={mode==='fitgurt'&&!busy?f=>{setFile(f);setError('');}:undefined}/>
        {matches.map(x=><button type="button" key={x.sale_id} onClick={()=>choose(x)} className="block w-full rounded-lg border p-2 text-left text-sm">{x.invoice_number} · {x.client_name} · {money(x.balance,x.currency)}</button>)}
        {selected&&mode==='fitgurt'&&<CollectionPaymentReceipt key={selected.sale_id} companyId={companyId} saleId={selected.sale_id}
          invoice={selected.invoice_number} remaining={selected.balance} initial={proof??undefined} historyOnly={!proof}
          onSaved={remaining=>{if(Number.isFinite(remaining))setSelected(s=>s&&({...s,balance:remaining}));}}/>}
        {onOpenLedger&&mode!=='fitgurt'&&(selected||cashea)&&<button type="button" className="rounded border px-3 py-2 text-sm" onClick={()=>onOpenLedger(cashea)}>{cashea?'Abrir conciliación de Cashea':mode==='clinic'?'Abrir facturación clínica':'Abrir Crédito'}</button>}
        {busy&&<p role="status" className="text-sm">Revisando…</p>}
        {error&&<p role="alert" className="text-sm text-rose-700">{error}</p>}
      </div>
      <form className="space-y-2 border-t p-3" onSubmit={send}>
        <label className="sr-only" htmlFor="lexx-instruction">Escribe una instrucción</label>
        <textarea id="lexx-instruction" className="w-full resize-none rounded-lg border p-2 text-sm" maxLength={500}
          value={text} onChange={e=>setText(e.target.value)} placeholder="Busca una factura o aplica este comprobante…" rows={2}/>
        {file&&<div className="flex min-w-0 items-center gap-2 text-xs"><span className="truncate">{file.name}</span>
          <button type="button" onClick={()=>{setFile(null);if(upload.current)upload.current.value='';}} className="underline" disabled={busy}>Quitar</button></div>}
        <div className="flex justify-between gap-2">
          <input ref={upload} type="file" accept=".pdf,.jpg,.jpeg,.png" hidden onChange={e=>{
            const f=e.currentTarget.files?.[0];if(!f)return;
            if(vatReceiptFileKind(f)&&/\.(?:pdf|jpe?g|png)$/i.test(f.name)){setFile(f);setError('');}
            else {setFile(null);setError('Elige un PDF, JPG o PNG de hasta 5 MB.');}
            e.currentTarget.value='';
          }}/>
          {mode==='fitgurt'&&<button type="button" className="flex items-center gap-1 rounded-lg border px-2 py-1 text-sm" disabled={busy} onClick={()=>upload.current?.click()}><Paperclip size={16}/>Adjuntar documento</button>}
          <button type="submit" className="flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-1 text-sm text-white disabled:opacity-40" disabled={busy||(!text.trim()&&!file)}><Send size={15}/>Enviar</button>
        </div>
      </form>
    </div>
  </dialog>;
}

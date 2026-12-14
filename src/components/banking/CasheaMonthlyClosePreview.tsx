import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { BankMovement } from '../../types';
import { findCloseDeposit, readMonthlyClose, readBncCredits, type BankEvidence, type MonthlyClose } from '../../domain/casheaMonthlyClose';

const usd = (v:number) => 'US$ '+v.toLocaleString('es-VE',{ minimumFractionDigits:2, maximumFractionDigits:2 });
const bs = (v:number) => 'Bs '+v.toLocaleString('es-VE',{ minimumFractionDigits:2, maximumFractionDigits:2 });
const field = 'w-full rounded border border-slate-300 bg-white p-2 text-sm';
type SavedClose = {period:string;pdf_name:string;receipt_name:string|null;saved_at:string;bank_current:boolean;invoice_current:boolean;snapshot:{entry:string;invoice:string;issueDate:string;depositDate:string;expectedCents:number;settlement:number;reference:string;bank:string}};
export function CasheaMonthlyClosePreview({bankMovements,companyId}:{bankMovements: readonly BankMovement[];companyId:string}) {
  const [month,setMonth]=useState('');
  const [saved,setSaved]=useState<SavedClose|null>(null);
  const [notice,setNotice]=useState('');
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const [importBnc,setImportBnc]=useState(false);
  const [lookupVersion,reloadLookup]=useState(0);
  const headers={'X-Company-Id':companyId};
  const urlFor=(period:string)=>'/api/bank-reconciliations/cashea-monthly-close/'+encodeURIComponent(period);
  const companyUnchanged=()=>localStorage.getItem('nexoss_active_company_id')===companyId;
  useEffect(()=>{
    if(!month || !companyId) {setSaved(null);setLoading(false);return;}
    const request=new AbortController();
    setSaved(null);setLoading(true);setNotice('');
    void fetch(urlFor(month),{headers:{'X-Company-Id':companyId},signal:request.signal})
      .then(async r=>{
        if(!r.ok)throw new Error('No se pudo comprobar si este mes ya está guardado.');
        const data=await r.json();
        if(!request.signal.aborted)setSaved(data.close??null);
      }).catch(e=>{if(!request.signal.aborted)setNotice(e instanceof Error?e.message:'No se pudo consultar.');})
      .finally(()=>{if(!request.signal.aborted)setLoading(false);});
    return ()=>request.abort();
  },[companyId,month,lookupVersion]);
  const [close,setClose] = useState<MonthlyClose | null>(null);
  const [error,setError] = useState('');
  const [filename,setFilename] = useState('');
  const [reference,setReference] = useState('');
  const [date,setDate] = useState('');
  const [rate,setRate] = useState('');
  const [bank,setBank] = useState('');
  const [invoice,setInvoice] = useState({document:'',issued:'',entry:''});
  const [pdf,setPdf] = useState<File|null>(null);
  const [receipt,setReceipt]=useState<File|null>(null);
  const [receiptError,setReceiptError]=useState('');
  const [pdfError,setPdfError] = useState('');
  const [pdfLink,setPdfLink]=useState('');
  const [statement,setStatement]=useState<{name:string; rows:BankEvidence[]}|null>(null);
  const [statementError,setStatementError]=useState('');
  const bankAttempt=useRef(0);
  const attempt = useRef(0);
  useEffect(() => () => { ++attempt.current; ++bankAttempt.current; },[]);
  useEffect(() => {
    if(!pdf){setPdfLink('');return;}
    const url=URL.createObjectURL(new Blob([pdf],{type:'application/octet-stream'})); setPdfLink(url);
    return ()=>URL.revokeObjectURL(url);
  },[pdf]);
  const banks=useMemo(()=>[...new Set(['BNC',...bankMovements.map(m=>m.banco)])].filter(Boolean).sort(),[bankMovements]);
  const result=close?findCloseDeposit(bankMovements,close,{reference,date,rate:Number(rate),bank}):null;
  const statementResult = close && statement ? findCloseDeposit(statement.rows,close,{reference,date,rate:Number(rate),bank:'BNC (extracto local)'}) : null;
  useEffect(()=>setImportBnc(false),[reference,bank,date,rate,month,statement]);
  useEffect(()=>setConfirmed(false),[reference,bank,date,rate,invoice,pdf,receipt,month,statement,importBnc]);
  const canImport=bank==='BNC'&&result?.matches.length===0&&statementResult?.matches.length===1;
  const willImport=canImport&&importBnc;
  const maySave=!!close && month===close.period && (result?.matches.length===1||willImport) && statementResult?.matches.length===1
    && !!invoice.document && !!invoice.entry && !!invoice.issued && !!pdf && !!receipt && !saved && !loading;
  async function saveClose(){
    if(!maySave||!confirmed||!close||!pdf||!receipt||busy||(!result?.matches[0]&&!willImport))return;
    if(!companyUnchanged()){setNotice('Cambió la empresa activa. Abre el cierre de nuevo.');return;}
    setBusy(true);setNotice('');
    try{
      const upload=async(file:File)=>{
        const bytes=new Uint8Array(await file.arrayBuffer());
        let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
        return btoa(binary);
      };
      const [pdfBase64,receiptBase64]=await Promise.all([upload(pdf),upload(receipt)]);
      if(!companyUnchanged())throw new Error('Cambió la empresa activa. No se envió el cierre.');
      const response=await fetch(urlFor(close.period),{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({
        ...close,movementId:result?.matches[0]?.id||'',importBnc:willImport,bank,reference,depositDate:date,rate:Number(rate),
        invoice:invoice.document,issueDate:invoice.issued,entry:invoice.entry,pdfName:pdf.name,pdfBase64,receiptName:receipt.name,receiptBase64
      })});
      const data=await response.json().catch(()=>({}));
      if(!response.ok||data.close?.period!==close.period)throw new Error(data.error||'No se confirmó el guardado. Consulta el período.');
      setSaved(data.close);setNotice('Cierre guardado con ambos PDF. No se aplicaron cuotas ni se modificó el Diario.');
    }catch(e){setNotice(e instanceof Error?e.message:'No se confirmó el guardado. Consulta el período.');}
    finally{setBusy(false);setConfirmed(false);}
  }
  async function downloadSaved(kind:'pdf'|'receipt'){
    if(!saved||!companyUnchanged())return;
    try{
      const r=await fetch(urlFor(saved.period)+'/'+kind,{headers});
      if(!r.ok)throw new Error('No se pudo descargar el PDF guardado.');
      const url=URL.createObjectURL(await r.blob());
      const link=document.createElement('a');link.href=url;link.download=(kind==='receipt'?'comprobante-pago-cashea-':'factura-comision-cashea-')+saved.period+'.pdf';link.click();
      setTimeout(()=>URL.revokeObjectURL(url),30_000);
    }catch(e){setNotice(e instanceof Error?e.message:'No se pudo descargar el PDF.');}
  }
  async function inspectBank(file: File) {
    const seq=++bankAttempt.current;
    setStatement(null);setStatementError('');
    if(!/\.(xlsx|csv)$/i.test(file.name)||file.size>5_000_000){setStatementError('Elige un extracto XLSX o CSV de hasta 5 MB.');return;}
    try{
      const XLSX=await import('xlsx');
      const input=/\.csv$/i.test(file.name)?await file.text():await file.arrayBuffer();
      const book=XLSX.read(input,{type:typeof input==='string'?'string':'array',raw:true,sheets:0,sheetRows:10002});
      const first=book.Sheets[book.SheetNames[0]];
      if(!first)throw new Error('No se pudo leer la primera hoja.');
      const table=XLSX.utils.sheet_to_json<unknown[]>(first,{header:1,raw:true,blankrows:false});
      if(first['!fullref'])throw new Error('El extracto es demasiado largo. Exporta solo las fechas que quieres revisar.');
      const rows=readBncCredits(table);
      if(!rows.length)throw new Error('No se encontraron filas de crédito con fecha, referencia e importe legibles.');
      if(bankAttempt.current===seq)setStatement({name:file.name,rows});
    }catch(e){if(bankAttempt.current===seq)setStatementError(e instanceof Error?e.message:'No se pudo leer el extracto.');}
  }
  async function inspect(file?:File) {
    const seq=++attempt.current;
    setClose(null);setError('');setFilename('');++bankAttempt.current;setStatement(null);setStatementError('');
    setReference('');setDate('');setRate('');setBank('');setPdf(null);setPdfError('');setReceipt(null);setReceiptError('');setInvoice({document:'',issued:'',entry:''});
    if(!file)return;
    if(!/\.xlsx$/i.test(file.name)||file.size>5_000_000) {setError('Elige el Excel original (.xlsx) de hasta 5 MB.');return;}
    try{
      const XLSX=await import('xlsx');
      const book=XLSX.read(await file.arrayBuffer(),{type:'array',sheetRows:160,sheets:0});
      const first=book.Sheets[book.SheetNames[0]];
      if(!first)throw new Error('El Excel no tiene una primera hoja de resumen.');
      const parsed=readMonthlyClose(XLSX.utils.sheet_to_json<unknown[]>(first,{header:1,raw:true,blankrows:false}));
      if(attempt.current===seq){setClose(parsed);setFilename(file.name);setMonth(parsed.period);reloadLookup(n=>n+1);}
    }catch(e){if(attempt.current===seq)setError(e instanceof Error?e.message:'No se pudo leer el reporte.');}
  }
  return <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-4" aria-labelledby="cashea-monthly-title">
    <div><h3 id="cashea-monthly-title" className="font-bold text-slate-900">Cierre mensual de Cashea</h3>
      <p className="text-sm text-slate-700">Compara el reporte, el depósito y la factura de comisión. Puedes archivar el vínculo y sus dos PDF sin registrar ingresos, gastos ni abonos.</p></div>
    <div className="flex flex-wrap items-end gap-2">
      <label className="block text-sm font-medium">Consultar un cierre guardado<input type="month" className={field} value={month} disabled={busy} onChange={e=>setMonth(e.target.value)} /></label>
      <button type="button" className="underline text-sm p-2" onClick={()=>reloadLookup(n=>n+1)} disabled={!month||loading||busy}>Consultar</button>
    </div>
    {loading&&<p role="status" className="text-sm">Consultando el cierre…</p>}
    {notice&&<p role="status" className="text-sm">{notice}</p>}
    {saved&&<div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-sm space-y-2">
      <strong>Cierre guardado · {saved.period}</strong>
      <p>Liquidación {usd(saved.snapshot.settlement/100)} · Depósito {bs(saved.snapshot.expectedCents/100)} · {saved.snapshot.bank} · Ref. {saved.snapshot.reference} · {saved.snapshot.depositDate}.</p>
      <p>Factura {saved.snapshot.invoice} del {saved.snapshot.issueDate} · Asiento {saved.snapshot.entry}.</p>
      {(!saved.bank_current||!saved.invoice_current)&&<p role="alert">Un registro de origen cambió o no está disponible. Revisa los datos del banco y del Diario.</p>}
      <button type="button" className="underline" onClick={()=>void downloadSaved('pdf')}>Descargar factura de comisión</button>
      {saved.receipt_name&&<button type="button" className="underline ml-3" onClick={()=>void downloadSaved('receipt')}>Descargar comprobante de pago</button>}
    </div>}
    <label className="block text-sm font-medium">Reporte financiero mensual de Cashea (.xlsx)
      <input className={field} type="file" disabled={busy} accept=".xlsx" onChange={e=>{const file=e.currentTarget.files?.[0]; e.currentTarget.value='';void inspect(file);}} /></label>
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    {close && <div className="space-y-4">
      <div className="rounded-lg bg-slate-50 p-3 text-sm"><strong>Período {close.period}</strong> · <span className="break-all">{filename}</span>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 mt-2">
        <dt>Cuotas faltantes</dt><dd>{usd(close.receivable)}</dd><dt>Servicio neto</dt><dd>{usd(close.serviceNet)}</dd>
        <dt>Incidencias</dt><dd>{usd(close.incidents)}</dd><dt>Ajustes</dt><dd>{usd(close.adjustments)}</dd>
        <dt className="font-bold">Liquidación neta</dt><dd className="font-bold">{usd(close.settlement)}</dd></dl></div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2"><h4 className="font-bold">Depósito del extracto</h4>
          <p className="text-sm">Compara con un extracto BNC local y con los movimientos existentes, sin crear un ingreso.</p>
          <label className="block text-sm">Extracto BNC (.xlsx o .csv)
          <input className={field} type="file" accept=".xlsx,.csv" onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void inspectBank(file);}} /></label>
          {statementError && <p role="alert" className="text-sm text-red-800">{statementError}</p>}
          {statement && <p className="text-sm break-all">{statement.name} · {statement.rows.length} créditos leídos. Archivo local, no importado.</p>}
          <label className="block text-sm">Banco<select className={field} value={bank} onChange={e=>setBank(e.target.value)}><option value="">Elige el banco</option>{banks.map(b=><option key={b}>{b}</option>)}</select></label>
          <label className="block text-sm">Referencia exacta<input className={field} value={reference} onChange={e=>setReference(e.target.value)} /></label>
          <label className="block text-sm">Fecha del depósito<input className={field} type="date" value={date} onChange={e=>setDate(e.target.value)} /></label>
          <label className="block text-sm">Tasa de referencia del depósito (Bs/USD)<input className={field} type="number" min="0.0001" step="0.0001" value={rate} onChange={e=>setRate(e.target.value)} /></label>
          {statementResult?.amount!=null && <p role="status" className="text-sm rounded bg-slate-50 p-2"><strong>Extracto BNC:</strong> {statementResult.matches.length===1?'una coincidencia por fecha, referencia e importe.':statementResult.matches.length>1?'más de una coincidencia; revisar duplicados.':'sin coincidencia exacta.'}</p>}
          {result?.amount!=null && <div role="status" className="text-sm rounded bg-slate-50 p-2">
            <strong>Movimientos de NEXOSS · esperado: {bs(result.amount)}.</strong>{' '}
            {result.matches.length===1?'Una coincidencia por banco, fecha, referencia y monto. Sin vincular.':result.matches.length>1?'Más de una coincidencia. Revisar duplicados.':'Sin coincidencia. No se aplicará a ninguna factura.'}
          </div>}
          <label className="block text-sm">PDF del comprobante de pago de Cashea
            <input className={field} type="file" accept=".pdf" disabled={busy} onChange={e=>{
              const file=e.currentTarget.files?.[0]; e.currentTarget.value='';
              if(!file)return;
              if(!/\.pdf$/i.test(file.name)||file.size>5_000_000){setReceipt(null);setReceiptError('Elige un PDF de hasta 5 MB.');return;}
              setReceipt(file);setReceiptError('');
            }} /></label>
          {receiptError && <p role="alert" className="text-sm text-red-800">{receiptError}</p>}
          {receipt && <p className="text-sm break-all">{receipt.name} <button type="button" className="underline" disabled={busy} onClick={()=>setReceipt(null)}>Quitar comprobante</button></p>}
          {canImport&&<label className="flex items-start gap-2 text-sm"><input type="checkbox" disabled={busy} checked={importBnc} onChange={e=>setImportBnc(e.target.checked)}/>Incorporar solo el crédito exacto del extracto BNC a Movimientos. No genera otro asiento ni abona facturas.</label>}
          {close.settlement<=0 && <p className="text-sm">El reporte no refleja un depósito neto a favor. Dale revisión contable; no se busca un crédito bancario.</p>}
        </div>
        <div className="space-y-2"><h4 className="font-bold">Factura de comisión</h4>
          <p className="text-sm">Conserva la fecha de emisión, aunque pertenezca a otro mes. Estos datos son de referencia, no un nuevo gasto.</p>
          <label className="block text-sm">N.º de factura<input className={field} value={invoice.document} onChange={e=>setInvoice({...invoice,document:e.target.value})}/></label>
          <label className="block text-sm">Fecha de emisión<input type="date" className={field} value={invoice.issued} onChange={e=>setInvoice({...invoice,issued:e.target.value})}/></label>
          <label className="block text-sm">N.º de asiento existente en el Diario<input className={field} value={invoice.entry} onChange={e=>setInvoice({...invoice,entry:e.target.value})}/></label>
          <label className="block text-sm">PDF de la factura de comisión<input className={field} type="file" accept=".pdf" onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(!file)return;if(!/\.pdf$/i.test(file.name)||file.size>5_000_000){setPdf(null);setPdfError('Elige un PDF de hasta 5 MB.');return;}setPdfError('');setPdf(file);}}/></label>
          {pdfError && <p className="text-sm text-red-800" role="alert">{pdfError}</p>}
          {pdf && pdfLink && <div className="flex flex-wrap gap-3 text-sm"><a className="underline" href={pdfLink} download={pdf.name}>Descargar copia local de {pdf.name}</a><button className="underline" type="button" onClick={()=>setPdf(null)}>Quitar PDF</button></div>}
        </div>
      </div>
      {maySave&&<div className="space-y-2">
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} />
          Confirmo que el extracto y ambos PDF corresponden a este cierre. Guardar solo la relación entre registros y sus comprobantes.</label>
        <button type="button" className="rounded bg-slate-900 text-white px-3 py-2 text-sm disabled:opacity-50" disabled={!confirmed||busy} onClick={()=>void saveClose()}>{busy?'Guardando…':'Guardar cierre y respaldos'}</button>
      </div>}
      <p className="text-sm bg-amber-50 text-amber-950 rounded-lg p-2">Un abono agrupado no se reparte sin el desglose de orden y cuota. El cierre no modifica saldos ni marca facturas como pagadas.</p>
    </div>}
  </section>;
}

import React, { useMemo, useState } from 'react';
import type { BankMovement, Sale } from '../../types';
import { canPreviewPosClose, emptyPosClose, previewPosClose, type PosCloseDraft } from '../../domain/posSettlementPreview';

const format = (cents: number | null) => cents === null ? '—' : (cents / 100).toLocaleString('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2}) + ' Bs';
const statuses = {'revisar':'Requiere revisión','sin-deposito':'Sin depósito encontrado','parcial':'Acreditación parcial','diferencia':'Diferencia a revisar','cuadra':'Cuadra numéricamente (provisional)'};

export function PosSettlementPreview(props:{companyId:string; role:string; industry:string; sales:Sale[]; movements:BankMovement[]}) {
  const [draft,setDraft]=useState(()=>emptyPosClose(props.companyId));
  const [submitted,setSubmitted]=useState(false);
  const allowed=canPreviewPosClose(props.companyId,props.role,props.industry);
  const result=useMemo(()=>submitted && allowed ? previewPosClose(draft,props):null,[draft,props,submitted,allowed]);
  if (!allowed || draft.companyId!==props.companyId) return null;
  const change=(key:keyof PosCloseDraft, value:string)=>{setDraft(current=>({...current,[key]:value}));setSubmitted(false);};
  const field=(key:keyof PosCloseDraft,label:string,type='text',placeholder='')=><label className="flex flex-col gap-1 text-sm font-medium text-slate-700" key={key}>{label}<input type={type} value={draft[key]} placeholder={placeholder} onChange={e=>change(key,e.target.value)} className="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" required /></label>;
  const banks=[...new Set(props.movements.map(m=>m.banco).filter(Boolean))].sort();
  return <section className="rounded-xl border border-slate-200 bg-white p-4 md:p-5 space-y-4">
    <div><h2 className="text-lg font-bold text-slate-900">Conciliación de lotes POS</h2><span className="text-xs font-semibold rounded-full bg-amber-100 px-2 py-1 text-amber-900">Piloto · solo vista previa</span>
      <p className="mt-2 text-sm text-slate-600">Compara los vouchers del cierre con las ventas y los depósitos importados de esta empresa. No guarda ni contabiliza movimientos.</p></div>
    <form className="space-y-3" onSubmit={e=>{e.preventDefault();setSubmitted(true);}}>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {field('merchant','Comercio / sucursal','text','MAKD Shop')}
        {field('terminal','Terminal POS')}
        {field('lot','Número de lote')}
        <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">Banco receptor<select value={draft.bank} onChange={e=>change('bank',e.target.value)} required className="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"><option value="">Seleccionar banco del extracto</option>{banks.map(b=><option key={b}>{b}</option>)}</select></label>
        {field('account','Cuenta receptora (últimos dígitos)')}
        {field('from','Ventas desde','date')}
        {field('closeDate','Fecha de cierre','date')}
        {field('depositThrough','Buscar depósitos hasta','date')}
        {field('gross','Bruto del cierre (Bs)','text','10000,00')}
        {field('fee','Comisión documentada (Bs)','text','0,00')}
        {field('withholding','Retención documentada (Bs)','text','0,00')}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">Detalle de vouchers (referencia;importe Bs)<textarea rows={5} required value={draft.vouchers} onChange={e=>change('vouchers',e.target.value)} placeholder={'000123;6000,00\n000124;4000,00'} className="font-mono rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"/></label>
        <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">Referencias de acreditaciones (una por línea)<textarea rows={5} value={draft.bankReferences} onChange={e=>change('bankReferences',e.target.value)} placeholder={'LIQ-12345\nLIQ-12346'} className="font-mono rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"/></label>
      </div>
      <p className="text-xs text-slate-500">Usa únicamente referencias del cierre y del extracto comprobado. No introduzcas números completos de tarjetas ni cuentas. Las ventas históricas no guardan terminal ni cuenta receptora por voucher: esta revisión numérica no confirma su titularidad.</p>
      <div className="flex flex-wrap gap-2"><button type="submit" className="rounded-lg bg-blue-700 text-white px-4 py-2 text-sm font-semibold">Comprobar lote</button><button type="button" className="rounded-lg border px-4 py-2 text-sm" onClick={()=>{setDraft(emptyPosClose(props.companyId));setSubmitted(false);}}>Limpiar</button></div>
    </form>
    {result && <div role="status" className="border-t pt-4 space-y-3">
      <h3 className="font-bold text-slate-900">{statuses[result.status]}</h3>
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2">
        {[['Bruto',result.gross],['Comisión',result.fee],['Retención',result.withholding],['Neto esperado',result.expected],['Banco',result.deposited],['Diferencia',result.difference]].map(([label,value])=><div key={String(label)} className="rounded-lg bg-slate-50 border border-slate-200 p-2"><div className="text-xs text-slate-600">{label}</div><strong className="text-sm">{format(value as number|null)}</strong></div>)}
      </div>
      {result.issues.length>0 && <ul className="rounded-lg bg-amber-50 p-3 list-disc list-inside text-sm text-amber-900">{result.issues.map((issue,i)=><li key={i}>{issue}</li>)}</ul>}
      <div className="grid md:grid-cols-2 gap-3">
        <div className="overflow-auto"><h4 className="font-semibold text-sm">Ventas vinculables · {format(result.voucherTotal)}</h4><table className="w-full text-sm text-left"><thead><tr><th>Voucher</th><th>Importe</th><th>Factura / estado</th></tr></thead><tbody>{result.vouchers.map((v,i)=><tr key={i} className="border-t"><td>{v.reference}</td><td>{format(v.cents)}</td><td>{v.invoice||v.state}</td></tr>)}</tbody></table></div>
        <div className="overflow-auto"><h4 className="font-semibold text-sm">Acreditaciones del extracto</h4><table className="w-full text-sm text-left"><thead><tr><th>Referencia</th><th>Importe</th><th>Estado</th></tr></thead><tbody>{result.deposits.map((v,i)=><tr key={i} className="border-t"><td>{v.reference}</td><td>{format(v.cents)}</td><td>{v.state}</td></tr>)}</tbody></table></div>
      </div>
      <p className="text-xs text-slate-500">No se ha conciliado ninguna venta ni depósito. La deduplicación entre cierres, el vínculo a cuenta real y los asientos contables requieren una fase posterior con comprobantes y aprobación.</p>
    </div>}
  </section>;
}

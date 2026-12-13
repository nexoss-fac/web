import { useEffect, useMemo, useState } from 'react';
import type { BankMovement, Sale } from '../../types';
import { casheaDetails, invoiceKey } from '../../domain/casheaExistingMovement';

type Preview = { invoice: string; quota: string; order: string; assigned: number; previous: number | null; remaining: number; alreadyApplied: boolean };
const usd = (amount: number) => 'US$' + amount.toFixed(2);

export function CasheaQuotaLinkModal({ movement, companyId, sales, onClose, onSaved }: {
  movement: BankMovement; companyId: string; sales: Sale[]; onClose: () => void; onSaved: (message: string) => void;
}) {
  const detail = casheaDetails(movement.notas);
  const matches = useMemo(() => sales.filter(s => !!invoiceKey(detail?.factura) && invoiceKey(s.numero_factura) === invoiceKey(detail?.factura)), [sales, detail?.factura]);
  const sale = matches.length === 1 && matches[0].estado !== 'anulada' ? matches[0] : null;
  const [order, setOrder] = useState('');
  const [date, setDate] = useState('');
  const [reference, setReference] = useState('');
  const [amountBs, setAmountBs] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [repairAvailable, setRepairAvailable] = useState(false);
  const [temporary, setTemporary] = useState<{order:string; source:string; target:string; balances:number[]; token?:string; expires?:number} | null>(null);
  const temporaryUrl = '/api/bank-reconciliations/' + encodeURIComponent(movement.id) + '/cashea-temporary-preview';
  useEffect(() => {
    if (sale || !detail?.orden) return;
    const controller = new AbortController();
    setRepairAvailable(false);
    setTemporary(null);
    void fetch(temporaryUrl,{
      method:'POST', headers:{'Content-Type':'application/json','X-Company-Id':companyId},
      body:JSON.stringify({companyId,mode:'available'}), signal:controller.signal,
    }).then(async r=>{ if(r.ok && (await r.json()).available && !controller.signal.aborted) setRepairAvailable(true); }).catch(()=>{});
    return () => controller.abort();
  },[sale,detail?.orden,companyId,temporaryUrl]);
  const viewTemporary = async (apply = false) => {
    setBusy(true);
    setError('');
    setTemporary(null);
    try {
      if (localStorage.getItem('nexoss_active_company_id') !== companyId) throw new Error('Cambió la empresa activa. Abre el movimiento nuevamente.');
      const r = await fetch(temporaryUrl,{method:'POST',headers:{'Content-Type':'application/json','X-Company-Id':companyId},
        body:JSON.stringify({companyId,mode:apply ? 'apply' : 'preview',token:apply ? temporary?.token : undefined,expires:apply ? temporary?.expires : undefined})});
      const result = await r.json().catch(()=>({}));
      if (apply) {
        if (!r.ok || result.applied!==true || result.quotaCount!==((temporary?.balances.length ?? 0)-1) || !Array.isArray(result.balances)
          || result.balances.at(-1)!==temporary?.balances.at(-1) || result.target!==temporary?.target) throw new Error(result.error || 'No se confirmó el resultado. Revisa la factura antes de reintentar.');
        onSaved('Abonos conciliados sin duplicar el ingreso. Factura '+result.target+' · Saldo Cashea '+usd(result.balances.at(-1))+'.');
        return;
      }
      if (!r.ok || !result.readOnly || !Array.isArray(result.balances)) throw new Error(result.error || 'La vista previa no está disponible.');
      setTemporary(result);
    } catch (e) {setError(e instanceof Error ? e.message : 'No se pudo comprobar el saldo.');}
    finally {setBusy(false);}
  };

  const run = async () => {
    if (!sale || busy) return;
    const applying = !!preview;
    setBusy(true);
    setError('');
    try {
      if (localStorage.getItem('nexoss_active_company_id') !== companyId) throw new Error('Cambió la empresa activa. Abre el movimiento nuevamente.');
      const response = await fetch('/api/bank-reconciliations/' + encodeURIComponent(movement.id) + '/cashea-quota', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Company-Id': companyId },
        body: JSON.stringify({ companyId, saleId: sale.id, order, date, reference, amountBs,
          mode: applying ? 'apply' : 'preview', confirmedOrder: applying, expectedRemaining: preview?.previous }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error || 'No se pudo confirmar la cuota.');
      if (applying || result.alreadyApplied) {
        onSaved((result.alreadyApplied ? 'Cuota ya registrada. ' : 'Cuota vinculada sin duplicar el ingreso. ') +
          (result.remaining > 0 ? 'Saldo pendiente: ' + usd(result.remaining) + '.' : 'Saldo Cashea en cero.'));
      } else {
        setPreview(result);
      }
    } catch (e) {
      setPreview(null);
      setError(e instanceof Error ? e.message : 'No se pudo consultar la cuota.');
    } finally { setBusy(false); }
  };

  return <div className="fixed inset-0 z-[120] grid place-items-center bg-slate-950/60 p-4">
    <section role="dialog" aria-modal="true" aria-label="Vincular cuota existente" className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-auto rounded-2xl bg-white p-5 shadow-xl">
      <h2 className="text-lg font-bold text-slate-900">Vincular cuota existente</h2>
      <p className="text-sm text-slate-600">Se usa el ingreso que ya está en NEXOSS. No se crea otro movimiento.</p>
      <p className="rounded-lg bg-slate-100 p-2 text-sm">Factura del reporte: <strong>{detail?.factura}</strong> · Cuota: {detail?.cuota}</p>
      {!sale && repairAvailable ? <div className="space-y-3">
        <p className="text-sm">Vista previa de los abonos existentes. Consultar no guarda cambios.</p>
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        {temporary && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm">
          Orden {temporary.order} · {temporary.source} en Cashea · <strong>{temporary.target}</strong> en NEXOSS<br />
          Saldo proyectado: {temporary.balances.map(usd).join(' → ')}
        </p>}
        <button type="button" disabled={busy} onClick={() => void viewTemporary()} className="rounded bg-slate-900 px-3 py-2 text-sm font-bold text-white">
          {busy ? 'Verificando…' : 'Ver saldo de la corrección puntual'}
        </button>
        {temporary?.token && <button type="button" disabled={busy} onClick={() => void viewTemporary(true)}
          className="ml-2 rounded bg-emerald-800 px-3 py-2 text-sm font-bold text-white">Confirmar abonos existentes</button>}
      </div> : !sale ? <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">No hay una coincidencia única. Revisa la orden en Cashea. Este movimiento queda pendiente.</p>
        : <form className="space-y-3" onSubmit={e => { e.preventDefault(); void run(); }}>
          <p className="text-sm">Factura en NEXOSS: <strong>{sale.numero_factura}</strong> ({String(sale.fecha || '').slice(0,10)}) · {sale.cliente_nombre}</p>
          <fieldset disabled={busy || !!preview} className="space-y-2 text-sm">
            <label className="block">Número de orden verificado en el portal Cashea<input autoFocus className="block w-full rounded border p-2" required maxLength={120} value={order} onChange={e => setOrder(e.target.value)} /></label>
            <label className="block">Referencia en el extracto bancario<input className="block w-full rounded border p-2" required maxLength={60} value={reference} onChange={e => setReference(e.target.value)} /></label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label>Fecha en el extracto<input type="date" className="block w-full rounded border p-2" required value={date} onChange={e => setDate(e.target.value)} /></label>
              <label>Importe en Bs (sin miles)<input inputMode="decimal" className="block w-full rounded border p-2" required value={amountBs} onChange={e => setAmountBs(e.target.value)} /></label>
            </div>
          </fieldset>
          {error && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{error}</p>}
          {preview && preview.previous !== null && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm">
            Orden {preview.order}, cuota {preview.quota}. De {usd(preview.previous)} pendientes se aplican <strong>{usd(preview.assigned)}</strong>. {preview.remaining ? 'Queda pendiente ' + usd(preview.remaining) + '.' : 'El saldo Cashea queda en cero.'}
          </p>}
          <div className="flex flex-wrap justify-end gap-2">
            {preview && <button type="button" disabled={busy} className="rounded border px-3 py-2 text-sm" onClick={() => setPreview(null)}>Editar verificación</button>}
            <button type="submit" disabled={busy} className="rounded bg-slate-900 px-3 py-2 text-sm font-bold text-white disabled:opacity-60">
              {busy ? 'Verificando…' : preview ? 'Confirmar vínculo' : 'Ver saldo antes de aplicar'}
            </button>
          </div>
        </form>}
      <button type="button" disabled={busy} className="rounded border px-3 py-2 text-sm" onClick={onClose}>Cerrar</button>
    </section>
  </div>;
}

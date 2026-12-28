import React, { useEffect, useState } from 'react';
import { Save, ShieldCheck } from 'lucide-react';
import { parseCompanyPaymentProcesses, type CompanyPaymentProcesses } from '../../domain/companyPaymentProcesses';
import { PAYMENT_PROCESSES_UPDATED, useCompanyPaymentProcesses } from '../../hooks/useCompanyPaymentProcesses';

const options: { key: keyof CompanyPaymentProcesses; label: string; description: string }[] = [
  { key: 'cashea', label: 'Cashea', description: 'Muestra el financiamiento y su división inicial/cuotas en nuevas facturas del POS.' },
  { key: 'bdvVerification', label: 'Verificar Pago Móvil (BDV)', description: 'Permite la comprobación en línea. No elimina las cuentas de pago manual ni configura la conexión bancaria.' },
  { key: 'binancePayRequested', label: 'Binance Pay (solicitar integración)', description: 'Registra que la empresa quiere este cobro. Aún requiere pruebas y conexión de solo lectura; no activa un proveedor ni permite cobros.' },
];

export function CompanyPaymentProcessSettings({ companyId }: { companyId: string }) {
  const { view, error, retry } = useCompanyPaymentProcesses(companyId);
  const [draft, setDraft] = useState<CompanyPaymentProcesses | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    setDraft(view?.processes ?? null);
  }, [view]);
  async function save() {
    if (!draft || !view?.canEdit || saving) return;
    setSaving(true); setNotice('');
    try {
      const response = await fetch('/api/company/payment-processes', {
        method: 'PUT', headers: { 'x-company-id': companyId, 'content-type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify(draft),
      });
      const result = await response.json();
      if (!response.ok || result?.companyId !== companyId || !parseCompanyPaymentProcesses(result.processes)) throw new Error('No se pudieron guardar los procesos.');
      setNotice('Configuración guardada. Binance Pay todavía no está integrado.');
      window.dispatchEvent(new CustomEvent(PAYMENT_PROCESSES_UPDATED, { detail: companyId }));
    } catch {
      setNotice('No se pudieron guardar los procesos. Vuelve a intentarlo.');
    } finally { setSaving(false); }
  }
  return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 lg:col-span-2">
    <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900"><ShieldCheck className="h-5 w-5 text-indigo-600" /> Procesos de cobro de esta empresa</h3>
    <p className="mt-1 text-sm text-slate-500">La propietaria decide qué procesos utilizará el punto de venta. Los cobros y facturas ya registrados no se modifican.</p>
    {error ? <p role="alert" className="mt-3 text-sm text-red-700">{error} <button type="button" className="underline" onClick={retry}>Reintentar</button></p>
      : !view || !draft ? <p className="mt-3 text-sm text-slate-500">Cargando configuración…</p>
      : <>
        <div className="mt-3 grid gap-2 md:grid-cols-3">
          {options.map(option => <label key={option.key} className="rounded-xl border border-slate-200 p-3 text-sm">
            <span className="flex items-start gap-2 font-bold text-slate-800">
              <input type="checkbox" className="mt-1" checked={draft[option.key]} disabled={!view.canEdit || saving} onChange={event => setDraft(current => current ? { ...current, [option.key]: event.target.checked } : current)} />
              {option.label}
            </span>
            <span className="mt-1 block text-xs text-slate-600">{option.description}</span>
            {option.key === 'bdvVerification' && draft.bdvVerification && !view.bdvVerificationAvailable && <span className="mt-2 block text-xs font-bold text-amber-700">Pendiente de conexión para esta empresa</span>}
            {option.key === 'binancePayRequested' && <span className="mt-2 block text-xs font-bold text-amber-700">No disponible todavía</span>}
          </label>)}
        </div>
        {view.canEdit ? <button type="button" disabled={saving} onClick={() => void save()} className="mt-3 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50"><Save className="h-4 w-4" /> Guardar procesos de cobro</button>
          : <p className="mt-3 text-xs text-slate-500">Solo la propietaria puede cambiar esta configuración.</p>}
        {notice && <p role="status" className="mt-2 text-sm text-slate-700">{notice}</p>}
      </>}
  </section>;
}

import React, { useState } from 'react';
import type { DentalService } from '../../domain/dentalCatalog';

export type OpenDentalCatalog = { enabled: true; revision: number; services: DentalService[] };

export function DentalCatalogPanel({ catalog, canEdit, save }: {
  catalog: OpenDentalCatalog;
  canEdit: boolean;
  save: (services: DentalService[], revision: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState<DentalService[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const rows = draft ?? catalog.services;
  const change = (id: string, data: Partial<DentalService>) => setDraft(current =>
    current?.map(service => service.id === id ? { ...service, ...data } : service) ?? null);
  return <section className="rounded-xl border border-slate-200 bg-white p-5">
    <h2 className="text-lg font-semibold">Catálogo de servicios dentales</h2>
    <p className="mt-2 text-sm text-slate-600">Confirma qué servicios ofrece la clínica. Solo los activos se sugieren al agendar. Este catálogo no descuenta inventario ni configura precios.</p>
    {saved && <p role="status" className="mt-3 text-sm text-teal-800">Catálogo guardado.</p>}
    {error && <p role="alert" className="mt-3 text-sm text-rose-800">{error}</p>}
    <form className="mt-4 space-y-3" onSubmit={async event => {
      event.preventDefault();
      if (!draft || saving) return;
      setSaving(true); setError(''); setSaved(false);
      try { await save(draft, catalog.revision); setDraft(null); setSaved(true); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo guardar el catálogo.'); }
      finally { setSaving(false); }
    }}>
      {rows.length === 0 && <p className="text-sm text-slate-600">No hay servicios en el catálogo.</p>}
      {rows.map(service => draft
        ? <fieldset key={service.id} disabled={saving} className="grid gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-[2fr_1fr_auto_auto] sm:items-end">
            <label className="text-sm">Servicio<input required maxLength={120} value={service.name} onChange={e => change(service.id, { name: e.target.value })} className="mt-1 block w-full rounded border border-slate-300 p-2" /></label>
            <label className="text-sm">Minutos (opcional)<input type="number" min={5} max={720} value={service.durationMinutes ?? ''} onChange={e => change(service.id, { durationMinutes: e.target.value ? e.target.valueAsNumber : null })} className="mt-1 block w-full rounded border border-slate-300 p-2" /></label>
            <label className="flex items-center gap-2 p-2 text-sm"><input type="checkbox" checked={service.active} onChange={e => change(service.id, { active: e.target.checked })} />Activo</label>
            <button type="button" aria-label={'Quitar ' + (service.name || 'servicio sin nombre')} onClick={() => setDraft(current => current?.filter(x => x.id !== service.id) ?? null)} className="rounded border border-slate-300 p-2 text-sm">Quitar</button>
          </fieldset>
        : <div key={service.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 text-sm"><strong>{service.name}</strong><span>{service.durationMinutes ? service.durationMinutes + ' min · ' : ''}{service.active ? 'Activo' : 'Por confirmar'}</span></div>)}
      {canEdit && (draft ? <div className="flex flex-wrap gap-2">
        <button type="button" disabled={saving || draft.length >= 60} onClick={() => setDraft([...draft, { id: crypto.randomUUID(), name: '', durationMinutes: null, active: false }])} className="rounded border border-slate-300 px-3 py-2 text-sm">Añadir servicio</button>
        <button type="submit" disabled={saving} className="rounded bg-[#102b4c] px-3 py-2 text-sm text-white">{saving ? 'Guardando…' : 'Guardar catálogo'}</button>
        <button type="button" disabled={saving} onClick={() => { setDraft(null); setError(''); }} className="rounded px-3 py-2 text-sm">Cancelar</button>
      </div> : <button type="button" onClick={() => { setSaved(false); setDraft(catalog.services); }} className="rounded bg-[#102b4c] px-3 py-2 text-sm text-white">Editar catálogo</button>)}
    </form>
  </section>;
}

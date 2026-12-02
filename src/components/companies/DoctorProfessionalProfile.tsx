import React, { useEffect, useId, useRef, useState } from 'react';
import { BriefcaseMedical, X } from 'lucide-react';
import {
  OPEN_PROFESSIONAL_PROFILE_EVENT, PROFESSIONAL_PROFILE_UPDATED_EVENT, professionalProfileFields,
  type DoctorProfessionalProfile,
} from '../../domain/doctorProfessionalProfile';

type Props = { companyId: string; companyName: string; suggestedName?: string | null };
type LoadState = 'loading' | 'complete' | 'incomplete' | 'failed';
const fields = Object.entries(professionalProfileFields) as [keyof DoctorProfessionalProfile, { label: string; length: number }][];
const blankProfile = (name: Props['suggestedName']): DoctorProfessionalProfile => ({
  fullName: (name || '').slice(0, professionalProfileFields.fullName.length), professionalTitle: '', specialty: '', mpps: '', cmeb: '',
});

export function DoctorProfessionalProfile({ companyId, companyName, suggestedName }: Props) {
  const [state, setState] = useState<LoadState>('loading');
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState<DoctorProfessionalProfile>(() => blankProfile(suggestedName));
  const [saved, setSaved] = useState<DoctorProfessionalProfile | null>(null);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const write = useRef<AbortController | null>(null);
  const titleId = useId();

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/health/professional-profile', {
          headers: { 'X-Company-Id': companyId }, signal: controller.signal, cache: 'no-store',
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'No se pudo leer tu perfil profesional.');
        if (controller.signal.aborted) return;
        setSaved(data.profile || null);
        setForm(data.profile || blankProfile(suggestedName));
        setState(data.complete ? 'complete' : 'incomplete');
        if (!data.complete) setOpen(true);
      } catch {
        if (!controller.signal.aborted) {
          setState('failed');
          setError('No se pudo consultar tu perfil. Puedes abrirlo para volver a completar tus datos.');
        }
      }
    }
    void load();
    return () => { controller.abort(); write.current?.abort(); };
  }, [companyId, suggestedName]);

  useEffect(() => {
    function show() { setOpen(true); }
    window.addEventListener(OPEN_PROFESSIONAL_PROFILE_EVENT, show);
    return () => window.removeEventListener(OPEN_PROFESSIONAL_PROFILE_EVENT, show);
  }, []);

  useEffect(() => {
    const current = dialog.current;
    if (open && current && !current.open) current.showModal();
    if (!open && current?.open) current.close();
  }, [open]);

  function dismiss() {
    if (saving) return;
    setForm(saved || blankProfile(suggestedName));
    if (state !== 'failed') setError('');
    setOpen(false);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving || state === 'loading') return;
    if (fields.some(([key]) => !form[key].trim())) {
      setError('Completa todos los campos para guardar tu perfil.');
      return;
    }
    const controller = new AbortController();
    write.current?.abort();
    write.current = controller;
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/health/professional-profile', {
        method: 'PUT',
        headers: { 'X-Company-Id': companyId, 'Content-Type': 'application/json' },
        body: JSON.stringify(form), signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo guardar tu perfil profesional.');
      if (controller.signal.aborted) return;
      setSaved(data.profile); setForm(data.profile); setState('complete'); setOpen(false);
      window.dispatchEvent(new CustomEvent(PROFESSIONAL_PROFILE_UPDATED_EVENT, { detail: { companyId } }));
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudo guardar tu perfil.');
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <>
    <button type="button" onClick={() => setOpen(true)}
      className="fixed right-4 bottom-24 lg:right-6 lg:bottom-7 z-40 flex items-center gap-2 rounded-full border border-teal-200 bg-white px-3 py-2 text-sm font-semibold text-teal-900 shadow-lg focus-visible:outline focus-visible:outline-teal-700">
      <BriefcaseMedical aria-hidden className="h-4 w-4" />
      {state === 'incomplete' ? 'Completar perfil médico' : 'Perfil profesional'}
    </button>
    <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); dismiss(); }}
      className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl backdrop:bg-slate-950/60 sm:p-7">
      <form onSubmit={submit}>
        <div className="flex items-start justify-between gap-4">
          <div><h2 id={titleId} className="text-lg font-bold">Perfil profesional en {companyName}</h2>
            <p className="mt-1 text-sm text-slate-600">Completa los datos que se incluirán en tus documentos clínicos nuevos. No se modifican documentos anteriores.</p>
          </div>
          <button type="button" onClick={dismiss} disabled={saving} aria-label="Cerrar perfil" className="rounded-lg p-2"><X aria-hidden className="h-4 w-4" /></button>
        </div>
        {error && <p role="alert" className="mt-4 rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
        {state === 'loading' ? <p role="status" className="mt-4 text-sm">Consultando el perfil…</p> : <fieldset disabled={saving} className="mt-4 grid min-w-0 gap-3 sm:grid-cols-2">
          {fields.map(([key, field]) => {
            const inputId = titleId + '-' + key;
            return <div key={key} className={key === 'fullName' ? 'sm:col-span-2' : ''}>
              <label htmlFor={inputId} className="mb-1 block text-sm font-medium">{field.label} <span className="text-slate-500">(obligatorio)</span></label>
              <input id={inputId} type="text" required maxLength={field.length} value={form[key]}
                onChange={event => setForm(current => ({ ...current, [key]: event.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700" />
            </div>;
          })}
        </fieldset>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={dismiss} disabled={saving} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">{state === 'complete' ? 'Cancelar' : 'Completar después'}</button>
          <button disabled={saving || state === 'loading'} className="rounded-lg bg-teal-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{saving ? 'Guardando…' : 'Guardar perfil'}</button>
        </div>
      </form>
    </dialog>
  </>;
}

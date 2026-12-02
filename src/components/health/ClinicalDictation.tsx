import React, { useEffect, useId, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import {
  createLocalClinicalDictation, EMPTY_DICTATION_STATE, isDictationBusy, MAX_DICTATION_LENGTH,
  type LocalSpeechHost,
} from './localClinicalDictation';

interface ClinicalDictationProps {
  label: string;
  /** Key changes when either the record or the destination clinical field changes. */
  contextKey: string;
  maxLength?: number;
  /** Receives reviewed text, not an instruction to persist the clinical record. */
  onApply: (text: string) => void;
}

export function ClinicalDictation({ contextKey, ...props }: ClinicalDictationProps) {
  // Unmount immediately on patient/field change rather than rendering an old
  // draft under the new destination while an effect waits to run.
  return <ClinicalDictationDraft key={contextKey} {...props} />;
}

function ClinicalDictationDraft({ label, maxLength = MAX_DICTATION_LENGTH, onApply }: Omit<ClinicalDictationProps, 'contextKey'>) {
  const limit = Number.isFinite(maxLength) ? Math.min(Math.max(1, Math.trunc(maxLength)), MAX_DICTATION_LENGTH) : MAX_DICTATION_LENGTH;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(EMPTY_DICTATION_STATE);
  const controller = useRef<ReturnType<typeof createLocalClinicalDictation> | null>(null);

  useEffect(() => {
    const host = typeof window === 'undefined' ? undefined : window as unknown as LocalSpeechHost;
    const local = createLocalClinicalDictation(host, setState, limit);
    controller.current = local;
    setOpen(false);
    setState(EMPTY_DICTATION_STATE);
    const onPageHide = () => { local.discard(); setOpen(false); };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      local.destroy();
      if (controller.current === local) controller.current = null;
    };
  }, [limit]);

  const busy = isDictationBusy(state);

  return <div className="space-y-2">
    <button type="button" onClick={() => {
      if (open) controller.current?.discard();
      setOpen(!open);
    }} aria-expanded={open} aria-controls={id} className="inline-flex items-center gap-2 rounded-lg border border-teal-800 px-3 py-2 text-xs font-semibold text-teal-900 hover:bg-teal-50">
      <Mic aria-hidden="true" className="h-4 w-4" />
      {open ? 'Cerrar y descartar borrador' : 'Dictar por voz'}
    </button>
    {open && <section id={id} aria-labelledby={id + '-title'} className="space-y-3 rounded-lg border border-teal-100 bg-teal-50 p-3">
      <h3 id={id + '-title'} className="text-sm font-semibold text-slate-900">Borrador de dictado: {label}</h3>
      <p className="text-xs text-slate-700">El dictado funciona solo en el dispositivo. NEXOSS no envía ni guarda el audio. Revisa el borrador antes de incorporarlo; aún no se guarda en la ficha.</p>
      <div className="flex flex-wrap gap-2">
        {!busy ? <button type="button" disabled={state.draft.length >= limit} onClick={() => void controller.current?.start()} className="inline-flex items-center gap-2 rounded-lg bg-teal-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
          <Mic aria-hidden="true" className="h-4 w-4" /> Iniciar micrófono
        </button> : <button type="button" disabled={state.phase === 'stopping'} onClick={() => controller.current?.stop()} className="inline-flex items-center gap-2 rounded-lg border border-teal-900 px-3 py-2 text-xs font-semibold text-teal-900 disabled:opacity-50">
          <Square aria-hidden="true" className="h-3 w-3" /> {state.phase === 'checking' ? 'Cancelar comprobación' : 'Detener micrófono'}
        </button>}
      </div>
      <p role="status" className="text-xs text-slate-700">{state.notice}</p>
      <label className="block text-xs font-semibold text-slate-800" htmlFor={id + '-draft'}>Texto para revisar</label>
      <textarea id={id + '-draft'} rows={4} value={state.draft} readOnly={busy} maxLength={limit} onChange={event => controller.current?.edit(event.target.value)}
        placeholder="Dicta o escribe aquí y revisa las palabras, números y abreviaturas."
        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700" />
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || !state.draft.trim()} onClick={() => {
          const value = controller.current?.apply();
          if (value) {
            onApply(value);
            setOpen(false);
          }
        }} className="rounded-lg bg-teal-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Incorporar texto</button>
        <button type="button" onClick={() => { controller.current?.discard(); setOpen(false); }} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800">Descartar</button>
      </div>
    </section>}
  </div>;
}

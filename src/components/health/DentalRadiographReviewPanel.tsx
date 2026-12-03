import React, { useEffect, useId, useRef, useState } from 'react';
import {
  dentalRadiographReviewPath, dentalRadiographTextFields, emptyDentalRadiographReview, parseDentalRadiographReview,
  type DentalRadiographQuality, type DentalRadiographReview, type DentalRadiographReviewVersion, type DentalRadiographSnapshot,
} from '../../domain/dentalRadiographReview';
import { OPEN_PROFESSIONAL_PROFILE_EVENT } from '../../domain/doctorProfessionalProfile';

const button = 'rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50';
const qualityLabels: Record<DentalRadiographQuality, string> = {
  assessable: 'Evaluable',
  limited: 'Evaluable con limitaciones',
  'not-assessable': 'No evaluable',
};
const versionLabel = (entry: DentalRadiographReviewVersion) => {
  const date = new Date(entry.reviewedAt);
  return 'Versión ' + entry.revision + ' · ' + entry.reviewer
    + (Number.isNaN(date.getTime()) ? '' : ' · ' + date.toLocaleString('es-VE', { timeZone: 'America/Caracas' }));
};
type Props = { companyId: string; patientId: string; studyId: string; studyLabel: string };

export function DentalRadiographReviewPanel(props: Props) {
  const key = JSON.stringify([props.companyId, props.patientId, props.studyId]);
  return <ReviewScope key={key} {...props} />;
}

function ReviewScope({ companyId, patientId, studyId, studyLabel }: Props) {
  const id = useId();
  const path = dentalRadiographReviewPath(patientId, studyId);
  const active = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [current, setCurrent] = useState<DentalRadiographSnapshot | null>(null);
  const [previous, setPrevious] = useState<DentalRadiographSnapshot | null>(null);
  const [history, setHistory] = useState<DentalRadiographReviewVersion[]>([]);
  const [qualityChosen, setQualityChosen] = useState(false);
  const [draft, setDraft] = useState(emptyDentalRadiographReview);
  const [profileNeeded, setProfileNeeded] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const dirty = JSON.stringify(draft) !== JSON.stringify(current?.assessment ?? emptyDentalRadiographReview());
  const values = previous?.assessment ?? draft;
  const request = () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    return controller.signal;
  };

  useEffect(() => () => active.current?.abort(), []);

  const load = async (revision?: number) => {
    const signal = request();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch(path + (revision ? '?revision=' + revision : ''), {
        headers: { 'X-Company-Id': companyId }, cache: 'no-store', signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo cargar la revisión.');
      if (signal.aborted) return;
      if (revision) setPrevious(data.record);
      else {
        setCurrent(data.record);
        setQualityChosen(Boolean(data.record));
        setDraft(data.record?.assessment ?? emptyDentalRadiographReview());
        setPrevious(null);
        setHistory(data.history);
        setProfileNeeded(false);
        setConflict(false);
        setReady(true);
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudo cargar la revisión.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };

  const close = () => {
    if (busy || (dirty && !window.confirm('¿Cerrar y descartar los cambios sin guardar?'))) return;
    active.current?.abort();
    setOpen(false);
    setReady(false);
    setCurrent(null);
    setQualityChosen(false);
    setDraft(emptyDentalRadiographReview());
    setPrevious(null);
    setHistory([]);
    setProfileNeeded(false);
    setConflict(false);
    setError('');
    setNotice('');
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !ready || !dirty || !qualityChosen || previous || conflict) return;
    const payload = parseDentalRadiographReview({ revision: current?.revision ?? 0, assessment: draft });
    if (!payload) {
      setError('Escribe el próximo paso. Para una imagen evaluable registra los hallazgos; si la calidad es limitada o no evaluable, explica por qué.');
      return;
    }
    const signal = request();
    setBusy(true);
    setError('');
    setNotice('');
    setProfileNeeded(false);
    try {
      const res = await fetch(path, {
        headers: { 'X-Company-Id': companyId, 'Content-Type': 'application/json' }, method: 'POST',
        body: JSON.stringify(payload), cache: 'no-store', signal,
      });
      const data = await res.json();
      if (signal.aborted) return;
      if (!res.ok) {
        setProfileNeeded(data.code === 'PROFESSIONAL_PROFILE_REQUIRED');
        setConflict(data.code === 'RADIOGRAPH_REVIEW_CONFLICT');
        throw new Error(data.error || 'No se pudo guardar la revisión.');
      }
      const record = data.record as DentalRadiographSnapshot;
      setCurrent(record);
      setDraft(record.assessment);
      setHistory(items => [record, ...items.filter(item => item.revision !== record.revision)].slice(0, 30));
      setNotice('Revisión guardada. Versión ' + record.revision + '.');
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudo guardar la revisión.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };

  return <>
    <button aria-expanded={open} aria-controls={id} type="button" className={button} disabled={open && busy}
      onClick={() => { if (open) close(); else { setOpen(true); void load(); } }}>
      {open ? 'Cerrar revisión' : 'Revisar radiografía'}
    </button>
    {open && <section id={id} aria-label="Revisión radiográfica" className="mt-3 space-y-3 rounded-lg border border-teal-100 bg-teal-50/50 p-3">
      <div>
        <p className="text-sm font-semibold">Revisión de {studyLabel}</p>
        <p className="text-xs text-slate-700">Contrasta la imagen original con el examen clínico. NEXOSS no interpreta la imagen ni genera un diagnóstico o tratamiento.</p>
      </div>
      {error && <p role="alert" className="rounded bg-rose-50 p-2 text-sm text-rose-900">{error}</p>}
      {profileNeeded && <button type="button" className={button} onClick={() => window.dispatchEvent(new Event(OPEN_PROFESSIONAL_PROFILE_EVENT))}>Abrir perfil profesional</button>}
      {notice && <p role="status" className="text-sm text-teal-900">{notice}</p>}
      {busy && <p role="status" className="text-sm">Procesando revisión…</p>}
      {(!ready && !busy) && <button type="button" className={button} onClick={() => void load()}>Reintentar</button>}
      {conflict && <button type="button" className={button} disabled={busy} onClick={() => {
        if (window.confirm('Puedes copiar tu borrador antes. ¿Descartarlo y cargar la última versión?')) void load();
      }}>Abrir última versión</button>}
      {ready && <>
        {previous ? <div className="text-xs">Solo lectura · {versionLabel(previous)}{' '}
          <button type="button" className={button} disabled={busy} onClick={() => setPrevious(null)}>Volver a la revisión actual</button>
        </div> : current && <p className="text-xs">{versionLabel(current)}</p>}
        <form onSubmit={save} className="space-y-3">
          <label className="grid gap-1 text-sm font-medium">Calidad
            <select className="rounded border border-slate-300 bg-white p-2" value={qualityChosen || previous ? values.quality : ''} required disabled={busy || !!previous || conflict} onChange={event => {
              const quality = event.target.value as DentalRadiographQuality;
              if (!quality) return;
              setQualityChosen(true);
              setDraft(old => ({ ...old, quality }));
            }}>
              <option value="" disabled>Seleccionar calidad</option>
              {Object.entries(qualityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <div className="grid gap-3 md:grid-cols-2">
            {dentalRadiographTextFields.map(({ key, label, max }) =>
              <label key={key} className="grid gap-1 text-sm font-medium">{label}
                <textarea rows={3} value={values[key]} maxLength={max} readOnly={busy || !!previous || conflict}
                  onChange={event => { const text = event.target.value; setDraft(old => ({ ...old, [key]: text })); }}
                  className="rounded border border-slate-300 bg-white p-2 font-normal" />
              </label>)}
          </div>
          {(qualityChosen || previous) && values.quality === 'not-assessable' && <p className="text-xs">Si no se puede evaluar la imagen, deja en blanco los hallazgos y la impresión. Indica la limitación y el próximo paso.</p>}
          {!previous && <button type="submit" disabled={busy || !dirty || !qualityChosen || conflict} className={button}>Guardar versión de la revisión</button>}
        </form>
        {!!history.length && <details className="rounded border border-slate-300 p-2">
          <summary className="cursor-pointer text-sm">Últimas versiones guardadas</summary>
          <ul className="mt-2 space-y-2">{history.map(entry => <li key={entry.revision}>
            <button type="button" className={button} disabled={busy || entry.revision === current?.revision} onClick={() => void load(entry.revision)}>
              {versionLabel(entry)}
            </button>
          </li>)}</ul>
        </details>}
      </>}
    </section>}
  </>;
}

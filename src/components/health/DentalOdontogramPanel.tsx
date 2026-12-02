import React, { useEffect, useRef, useState } from 'react';
import type { DentalChart, DentalChartResponse, DentalRevision, DentalSurface } from '../../domain/dentalOdontogram';
import { dentalArches, dentalSurfacesFor, dentitionLabel, dentitions, emptyDentalChart, surfaceLabel, validateDentalChartSave } from '../../domain/dentalOdontogram';

type DictationOptions = { fieldKey: string; append: (text: string) => void; maxLength: number };
type Props = { patientId: string; companyId?: string; isDoctor?: boolean; renderDictation?: (options: DictationOptions) => React.ReactNode };
type Selection = { tooth: string; surface: DentalSurface };
const fieldClass = 'w-full rounded-lg border border-slate-300 bg-white p-2 text-sm text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700';

function revisionLabel(entry: DentalRevision) {
  const date = new Date(entry.savedAt);
  return `Versión ${entry.revision} · ${entry.author}${Number.isNaN(date.getTime()) ? '' : ' · ' + date.toLocaleString('es-VE')}`;
}

export function DentalOdontogramPanel({ patientId, companyId, isDoctor = false, renderDictation }: Props) {
  const endpoint = '/api/health/patients/' + encodeURIComponent(patientId) + '/odontogram';
  const headers = { 'Content-Type': 'application/json', ...(companyId ? { 'x-company-id': companyId } : {}) };
  const [chart, setChart] = useState<DentalChart>(emptyDentalChart);
  const [original, setOriginal] = useState<DentalChart>(emptyDentalChart);
  const [revision, setRevision] = useState(0);
  const [history, setHistory] = useState<DentalRevision[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [previous, setPrevious] = useState<{ chart: DentalChart; revision: number } | null>(null);
  const [serverCanEdit, setServerCanEdit] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [readingHistory, setReadingHistory] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [profileNeeded, setProfileNeeded] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const historyRequest = useRef<AbortController | null>(null);
  const savingRequest = useRef<AbortController | null>(null);
  const ready = hasLoaded && !loading;
  const canEdit = ready && isDoctor && serverCanEdit && !previous;
  const shown = previous?.chart || chart;
  const dirty = JSON.stringify(original) !== JSON.stringify(chart);
  const visibleArches = shown.dentition === 'mixed' ? ['permanent', 'temporary'] as const : [shown.dentition];

  async function read(query: string, signal: AbortSignal): Promise<DentalChartResponse> {
    const response = await fetch(endpoint + query, { headers, signal, cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'No se pudo consultar el odontograma.');
    return data as DentalChartResponse;
  }

  async function loadLatest() {
    active.current?.abort();
    historyRequest.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setHasLoaded(false);
    setReadingHistory(false);
    setError('');
    setNotice('');
    try {
      const data = await read('', controller.signal);
      if (controller.signal.aborted) return;
      const current = data.chart ?? emptyDentalChart();
      setOriginal(current);
      setChart(current);
      setRevision(data.revision);
      setHistory(data.history);
      setNextBefore(data.nextBefore);
      setServerCanEdit(data.canEdit);
      setPrevious(null);
      setSelection(null);
      setConflict(false);
      setHasLoaded(true);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setServerCanEdit(false);
      setError(cause instanceof Error ? cause.message : 'No se pudo consultar el odontograma.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    void loadLatest();
    return () => {
      active.current?.abort();
      historyRequest.current?.abort();
      savingRequest.current?.abort();
    };
    // The containing patient record mounts a fresh keyed panel on patient/tenant change.
  }, [endpoint, companyId]);

  async function readHistory(requestedRevision?: number, before?: number) {
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    setReadingHistory(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (requestedRevision !== undefined) params.set('revision', String(requestedRevision));
      if (before !== undefined) params.set('before', String(before));
      const data = await read('?' + params, controller.signal);
      if (controller.signal.aborted) return;
      if (before !== undefined) {
        setHistory(current => [...current, ...data.history.filter(entry => !current.some(existing => existing.revision === entry.revision))]);
        setNextBefore(data.nextBefore);
      } else if (data.chart) {
        setPrevious({ chart: data.chart, revision: data.revision });
        setSelection(null);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudo consultar el historial.');
    } finally {
      if (!controller.signal.aborted) setReadingHistory(false);
    }
  }

  function updateMark(tooth: string, surface: DentalSurface, value: string | ((current: string) => string)) {
    setChart(current => {
      const index = current.marks.findIndex(mark => mark.tooth === tooth && mark.surface === surface);
      const note = typeof value === 'function' ? value(index >= 0 ? current.marks[index].note : '') : value;
      const marks = current.marks.slice();
      if (index >= 0) marks[index] = { tooth, surface, note };
      else marks.push({ tooth, surface, note });
      return { ...current, marks };
    });
    setNotice('');
  }

  function removeMark(tooth: string, surface: DentalSurface) {
    setChart(current => ({ ...current, marks: current.marks.filter(mark => mark.tooth !== tooth || mark.surface !== surface) }));
    setNotice('');
  }

  async function save() {
    if (!canEdit || saving || conflict || !dirty) return;
    const normalized = validateDentalChartSave({ revision, chart: { ...chart, marks: chart.marks.filter(mark => mark.note.trim()) } });
    if (!normalized) {
      setError('Revisa que las anotaciones tengan texto y no superen los límites.');
      return;
    }
    const controller = new AbortController();
    savingRequest.current = controller;
    setSaving(true);
    setError('');
    setNotice('');
    setProfileNeeded(false);
    try {
      const response = await fetch(endpoint, { method: 'POST', headers, signal: controller.signal, body: JSON.stringify(normalized) });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if (data.code === 'CHART_REVISION_CONFLICT') setConflict(true);
        if (data.code === 'PROFESSIONAL_PROFILE_REQUIRED') setProfileNeeded(true);
        throw new Error(data.error || 'No se pudo guardar el odontograma.');
      }
      setOriginal(data.chart);
      setChart(data.chart);
      setRevision(data.revision);
      setHistory(current => [{ revision: data.revision, author: data.author, savedAt: data.savedAt }, ...current]);
      setNotice(`Versión ${data.revision} guardada.`);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudo guardar el odontograma.');
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  const appendText = (current: string, next: string, max: number) => [current.trimEnd(), next.trim()].filter(Boolean).join(' ').slice(0, max);
  const selectedMark = selection && shown.marks.find(mark => mark.tooth === selection.tooth && mark.surface === selection.surface);
  const selectionKey = selection ? `${patientId}:${selection.tooth}:${selection.surface}` : '';
  const editable = canEdit && !saving && !readingHistory;

  return <section aria-label="Odontograma" className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="text-base font-semibold text-slate-900">Odontograma</h3>
        <p className="mt-1 text-sm text-slate-600">Selecciona una pieza FDI y una superficie. Registra solo lo observado en la consulta.</p>
      </div>
      {revision > 0 && <span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800">Versión {previous?.revision ?? revision}</span>}
    </div>
    {loading && <p role="status" className="text-sm text-slate-600">Cargando odontograma…</p>}
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
    {profileNeeded && <button type="button" className="rounded-lg border border-teal-700 px-3 py-2 text-sm text-teal-900" onClick={() => window.dispatchEvent(new Event('nexoss:open-professional-profile'))}>Abrir perfil profesional</button>}
    {conflict && <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
      Tu borrador sigue aquí. Puedes copiar las observaciones pendientes y volver a abrir la versión oficial para conciliar los cambios.
      <button type="button" onClick={() => { if (window.confirm('Al abrir la última versión se descartará este borrador local. ¿Continuar?')) void loadLatest(); }} className="mt-2 block rounded-lg border border-amber-700 px-3 py-2">Descartar borrador y recargar</button>
    </div>}
    {notice && <p role="status" className="rounded-lg bg-teal-50 p-3 text-sm text-teal-800">{notice}</p>}
    {!loading && !hasLoaded && <button type="button" className="text-sm font-semibold text-teal-800 underline" onClick={() => void loadLatest()}>Reintentar</button>}
    {ready && <>
      {previous && <div className="rounded-lg bg-indigo-50 p-3 text-sm text-indigo-900">
        Estás viendo una versión de solo lectura. {dirty && 'Tu borrador no se pierde.'}
        <button type="button" onClick={() => { setPrevious(null); setSelection(null); }} className="ml-2 font-semibold underline">Volver al odontograma actual</button>
      </div>}
      {!serverCanEdit && !previous && <p className="text-xs text-slate-500">Solo un profesional con rol Médico puede guardar cambios.</p>}
      <fieldset className="flex flex-wrap items-center gap-2" disabled={!editable}>
        <legend className="mb-2 text-xs font-semibold text-slate-700">Dentición</legend>
        {dentitions.map(kind => <button type="button" key={kind} aria-pressed={shown.dentition === kind} className={`rounded-lg border px-3 py-2 text-sm ${shown.dentition === kind ? 'border-teal-700 bg-teal-50 font-semibold text-teal-950' : 'border-slate-200 text-slate-700'}`} onClick={() => { setChart(current => ({ ...current, dentition: kind })); setSelection(null); setNotice(''); }}>
          {dentitionLabel[kind]}
        </button>)}
      </fieldset>
      <p className="text-xs text-slate-500">Derecha e izquierda corresponden al paciente. En dentición mixta se ven ambas denticiones.</p>
      {visibleArches.map(kind => <div key={kind} className="space-y-3">
        {dentalArches[kind].map((teeth, arch) => <div key={arch}>
          <p className="mb-1 text-xs font-semibold text-slate-700">{dentitionLabel[kind]} · Arcada {arch === 0 ? 'superior' : 'inferior'}</p>
          <div className="grid gap-2 lg:grid-cols-2">
            {[[teeth.slice(0, teeth.length / 2), 'Derecha del paciente'], [teeth.slice(teeth.length / 2), 'Izquierda del paciente']].map(([pieces, side]) => <div key={String(side)}>
              <p className="mb-1 text-[10px] text-slate-500">{side}</p>
              <div className={`grid gap-1 ${kind === 'permanent' ? 'grid-cols-8' : 'grid-cols-5'}`}>
                {(pieces as string[]).map(tooth => {
                  const count = shown.marks.filter(mark => mark.tooth === tooth && mark.note.trim()).length;
                  return <button type="button" key={tooth} aria-label={`Pieza ${tooth}${count ? ', con anotación' : ''}`} aria-pressed={selection?.tooth === tooth} className={`relative min-h-10 min-w-0 rounded-md border px-0.5 text-xs font-medium ${selection?.tooth === tooth ? 'border-teal-700 bg-teal-700 text-white' : count ? 'border-teal-600 bg-teal-50 text-teal-950' : 'border-slate-200 text-slate-800'}`}
                    onClick={() => setSelection({ tooth, surface: 'whole' })}>{tooth}{count > 0 && <span aria-hidden="true" className="absolute bottom-0.5 right-0.5 text-[8px]">●</span>}</button>;
                })}
              </div>
            </div>)}
          </div>
        </div>)}
      </div>)}
      {selection && <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
        <h4 className="text-sm font-semibold text-slate-900">Pieza {selection.tooth}</h4>
        <div className="flex flex-wrap gap-1.5">
          {dentalSurfacesFor(selection.tooth).map(surface => <button key={surface} type="button" aria-pressed={selection.surface === surface} className={`rounded-lg border px-2.5 py-1.5 text-xs ${selection.surface === surface ? 'border-teal-700 bg-white font-semibold text-teal-900' : 'border-slate-200 text-slate-700'}`} onClick={() => setSelection({ tooth: selection.tooth, surface })}>
            {surfaceLabel(surface, selection.tooth)}{shown.marks.some(mark => mark.tooth === selection.tooth && mark.surface === surface && mark.note.trim()) && <span aria-label=" con anotación"> •</span>}
          </button>)}
        </div>
        <label className="block space-y-1 text-xs font-semibold text-slate-700">
          <span>Hallazgo u observación · {surfaceLabel(selection.surface, selection.tooth)}</span>
          <textarea value={selectedMark?.note || ''} rows={2} maxLength={240} readOnly={!editable} className={fieldClass} onChange={event => updateMark(selection.tooth, selection.surface, event.target.value)} />
        </label>
        {editable && renderDictation?.({ fieldKey: selectionKey, maxLength: 240,
          append: value => updateMark(selection.tooth, selection.surface, current => appendText(current, value, 240)) })}
        {editable && selectedMark?.note && <button type="button" onClick={() => removeMark(selection.tooth, selection.surface)} className="text-xs font-semibold text-rose-800 underline">Quitar anotación del borrador</button>}
      </div>}
      {shown.marks.some(mark => mark.note.trim()) && <ul aria-label="Anotaciones registradas" className="space-y-1 text-sm text-slate-700">
        {shown.marks.filter(mark => mark.note.trim()).map(mark => <li key={`${mark.tooth}:${mark.surface}`}><strong>{mark.tooth} · {surfaceLabel(mark.surface, mark.tooth)}:</strong> {mark.note}</li>)}
      </ul>}
      <label className="block space-y-1 text-xs font-semibold text-slate-700">
        <span>Observaciones generales</span>
        <textarea value={shown.notes} rows={3} maxLength={2000} readOnly={!editable} className={fieldClass} onChange={event => { const notes = event.target.value; setChart(current => ({ ...current, notes })); setNotice(''); }} />
      </label>
      {editable && renderDictation?.({ fieldKey: patientId + ':general', maxLength: 2000,
        append: value => { setChart(current => ({ ...current, notes: appendText(current.notes, value, 2000) })); setNotice(''); } })}
      {canEdit && <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void save()} disabled={!dirty || saving || conflict || readingHistory} className="rounded-lg bg-[#102b4c] px-3.5 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Guardando…' : 'Guardar versión'}</button>
        {dirty && <span className="text-xs text-amber-800">Cambios sin guardar.</span>}
      </div>}
      <details className="rounded-lg border border-slate-200 p-3">
        <summary className="cursor-pointer text-sm font-semibold">Historial de versiones</summary>
        <div className="mt-2 space-y-2">
          {!history.length && <p className="text-sm text-slate-600">Aún no hay versiones guardadas.</p>}
          {history.map(entry => <button key={entry.revision} type="button" disabled={saving || readingHistory} className="block w-full rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:bg-slate-50 disabled:opacity-50" onClick={() => void readHistory(entry.revision)}>{revisionLabel(entry)}</button>)}
          {nextBefore && <button type="button" disabled={saving || readingHistory} className="text-sm font-semibold text-teal-800 underline" onClick={() => void readHistory(undefined, nextBefore)}>Cargar versiones anteriores</button>}
        </div>
      </details>
    </>}
  </section>;
}

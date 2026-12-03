import { DentalRadiographReviewPanel } from './DentalRadiographReviewPanel';
import { MEDICAL_ATTACHMENT_MAX_BYTES, medicalAttachmentLabels, medicalAttachmentPath } from '../../domain/medicalAttachments';
import { Camera, Download, FileImage, X } from 'lucide-react';
import React, { useEffect, useId, useRef, useState } from 'react';
import {
  DENTAL_STUDY_MAX_BYTES, dentalStudyFilename, dentalStudyKindLabels, dentalStudyPath,
  type DentalStudyKind, type DentalStudyMetadata,
} from '../../domain/dentalStudies';

type Visit = { id: string; consulted_at?: string; provider_name?: string };
type Props = { companyId: string; patientId: string; visits?: Visit[]; medical?: boolean; canReviewRadiographs?: boolean };
type Kind = DentalStudyKind | keyof typeof medicalAttachmentLabels;
type Attachment = Omit<DentalStudyMetadata, 'kind'> & { kind: Kind; storedSizeBytes?: number };
const formatSize = (size: number) => size < 1024 ? `${size} B` : size < 1048576 ? `${Math.round(size / 1024)} KB` : `${(size / 1048576).toFixed(1)} MB`;
function attachmentFilename(attachment: Attachment, medical: boolean) {
  return medical
    ? 'examen-' + attachment.studyDate + '-' + attachment.id.slice(0,8) + '.' + ({'image/jpeg':'jpg','image/png':'png','application/pdf':'pdf'})[attachment.mimeType]
    : dentalStudyFilename(attachment as DentalStudyMetadata);
}
const control = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const button = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold hover:bg-slate-100 disabled:opacity-50';

function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function formatDate(value: string): string {
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    : value;
}

function visitLabel(visit: Visit) {
  const date = visit.consulted_at ? new Date(visit.consulted_at) : null;
  return [date && Number.isFinite(date.getTime()) ? date.toLocaleDateString('es') : 'Consulta', visit.provider_name]
    .filter(Boolean).join(' · ');
}

async function apiError(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => null);
  return new Error(typeof body?.error === 'string' ? body.error : fallback);
}

export function DentalStudiesPanel(props: Props) {
  // Remount the whole scope if company or patient changes. Do not carry file
  // selection, pending requests, or diagnostic image object URLs to another chart.
  return <DentalStudiesScope key={JSON.stringify([props.companyId, props.patientId, props.medical])} {...props} />;
}

function DentalStudiesScope({ companyId, patientId, visits = [], medical = false, canReviewRadiographs = false }: Props) {
  const labelId = useId();
  const active = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const captureInput = useRef<HTMLInputElement>(null);
  const previewResource = useRef<string | null>(null);
  const downloadGeneration = useRef(0);
  const [opened, setOpened] = useState(false);
  const [records, setRecords] = useState<Attachment[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [kind, setKind] = useState<Kind>(medical ? 'labResult' : 'photograph');
  const [studyDate, setStudyDate] = useState(localToday);
  const [label, setLabel] = useState('');
  const [visitId, setVisitId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ url: string; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fileBusy, setFileBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const headers = { 'x-company-id': companyId };
  const route = medical ? medicalAttachmentPath : dentalStudyPath;
  const path = route(patientId);
  const labelFor = (value: Kind) => ({ ...dentalStudyKindLabels, ...medicalAttachmentLabels })[value];
  const limit = medical ? MEDICAL_ATTACHMENT_MAX_BYTES : DENTAL_STUDY_MAX_BYTES;
  const limitLabel = medical ? '12 MB' : '6 MB';

  useEffect(() => {
    const scope = new AbortController();
    active.current = scope;
    return () => {
      scope.abort();
      if (previewResource.current) URL.revokeObjectURL(previewResource.current);
    };
  }, []);

  const clearFile = () => {
    setFile(null);
    if (fileInput.current) fileInput.current.value = '';
    if (captureInput.current) captureInput.current.value = '';
  };

  const replacePreview = (image: { url: string; title: string } | null) => {
    if (previewResource.current) URL.revokeObjectURL(previewResource.current);
    previewResource.current = image?.url || null;
    setPreview(image);
  };

  const loadPage = async (offset: number) => {
    const signal = active.current?.signal;
    if (!signal || signal.aborted) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${path}?offset=${offset}`, { headers, signal, cache: 'no-store' });
      if (!response.ok) throw await apiError(response, 'No se pudieron cargar los estudios.');
      const page = await response.json() as { studies: Attachment[]; nextOffset: number | null };
      if (signal.aborted) return;
      setRecords(current => offset === 0 ? page.studies : [...current, ...page.studies.filter(r => !current.some(prior => prior.id === r.id))]);
      setNextOffset(page.nextOffset);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudieron cargar los estudios.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const signal = active.current?.signal;
    if (!signal || signal.aborted || saving || busy) return;
    setError('');
    setNotice('');
    if (!file || file.size < 1 || file.size > limit) {
      setError('Selecciona un archivo de hasta ' + limitLabel + '.');
      return;
    }
    setSaving(true);
    try {
      const response = await fetch(path, {
        method: 'POST', body: file, signal, cache: 'no-store',
        headers: {
          ...headers,
          'Content-Type': 'application/octet-stream',
          'x-nexoss-study-kind': kind,
          'x-nexoss-study-date': studyDate,
          'x-nexoss-study-label': encodeURIComponent(label.trim()),
          ...(visitId ? { 'x-nexoss-visit-id': visitId } : {}),
        },
      });
      if (!response.ok) throw await apiError(response, 'No se pudo guardar el archivo.');
      const saved = medical ? (await response.json()).study as Attachment : null;
      if (signal.aborted) return;
      clearFile();
      setLabel('');
      setNotice(medical && saved?.storedSizeBytes && saved.storedSizeBytes < saved.sizeBytes
        ? 'Guardado: ' + formatSize(saved.sizeBytes) + ' → ' + formatSize(saved.storedSizeBytes) + ' sin alterar el original.'
        : medical ? 'Archivo incorporado al expediente.' : 'Estudio incorporado al expediente.');
      await loadPage(0);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudo guardar el archivo.');
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  };

  const getFile = async (record: Attachment, mode: 'preview' | 'download') => {
    const signal = active.current?.signal;
    if (!signal || signal.aborted || fileBusy || (mode === 'preview' && record.mimeType === 'application/pdf')) return;
    setError('');
    const requestGeneration = ++downloadGeneration.current;
    setFileBusy(record.id);
    try {
      const response = await fetch(route(patientId, record.id), { headers, signal, cache: 'no-store' });
      if (!response.ok) throw await apiError(response, 'No se pudo abrir el estudio.');
      if (response.headers.get('content-type') !== record.mimeType) throw new Error('El archivo guardado tiene un formato inesperado.');
      const blob = await response.blob();
      if (signal.aborted || requestGeneration !== downloadGeneration.current) return;
      const url = URL.createObjectURL(blob);
      if (mode === 'preview') replacePreview({ url, title: record.label });
      else {
        const link = document.createElement('a');
        link.href = url;
        link.download = attachmentFilename(record, medical);
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2_000);
      }
    } catch (cause) {
      if (!signal.aborted && requestGeneration === downloadGeneration.current) setError(cause instanceof Error ? cause.message : 'No se pudo abrir el estudio.');
    } finally {
      if (!signal.aborted && requestGeneration === downloadGeneration.current) setFileBusy('');
    }
  };

  if (!companyId || !patientId) return null;
  const groups = new Map<string, Attachment[]>();
  for (const study of records) {
    const existing = groups.get(study.studyDate) || [];
    existing.push(study);
    groups.set(study.studyDate, existing);
  }

  return <section aria-labelledby={labelId} className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 id={labelId} className="flex items-center gap-2 font-semibold text-slate-900"><FileImage size={19} aria-hidden /> {medical ? 'Exámenes y archivos' : 'Fotos y radiografías'}</h3>
        <p className="mt-1 text-sm text-slate-600">{medical ? 'Adjunta resultados y estudios. NEXOSS reduce el peso al guardar cuando es posible, sin alterar el archivo original.' : 'Estudios privados de este expediente. Se conserva el archivo original.'}</p>
      </div>
      <button type="button" aria-expanded={opened} className={button} onClick={() => {
        if (opened) {
          downloadGeneration.current += 1;
          setFileBusy('');
          replacePreview(null);
          setOpened(false);
        } else {
          setOpened(true);
          if (!busy && !saving) void loadPage(0);
        }
      }}>{opened ? (medical ? 'Cerrar archivos' : 'Cerrar estudios') : (medical ? 'Abrir archivos' : 'Abrir estudios')}</button>
    </div>

    {opened && <>
      <form onSubmit={submit} className="space-y-3 rounded-xl bg-slate-50 p-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm font-medium">Tipo de estudio
            <select value={kind} disabled={saving} onChange={e => { setKind(e.target.value as Kind); clearFile(); }} className={control}>
              {Object.entries(medical ? medicalAttachmentLabels : dentalStudyKindLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-sm font-medium">Fecha del estudio
            <input type="date" min="1900-01-01" max="2099-12-31" value={studyDate} onChange={e => setStudyDate(e.target.value)} required disabled={saving} className={control} />
          </label>
          <label className="space-y-1 text-sm font-medium">Título (opcional)
            <input type="text" maxLength={120} value={label} onChange={e => setLabel(e.target.value)} disabled={saving} className={control} placeholder={medical ? 'Ej. Resultado de laboratorio' : kind === 'photograph' ? 'Ej. Vista frontal inicial' : 'Ej. Panorámica inicial'} />
          </label>
          <label className="space-y-1 text-sm font-medium">Consulta vinculada (opcional)
            <select value={visitId} onChange={e => setVisitId(e.target.value)} disabled={saving || !visits.length} className={control}>
              <option value="">{visits.length ? 'Sin vincular' : 'No hay consultas registradas'}</option>
              {visits.map(visit => <option key={visit.id} value={visit.id}>{visitLabel(visit)}</option>)}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="Elegir archivo del estudio" ref={fileInput} type="file" accept={kind === 'photograph' ? '.jpg,.jpeg,.png,image/jpeg,image/png' : '.jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf'} onChange={e => setFile(e.currentTarget.files?.[0] || null)} disabled={saving} className="block max-w-full text-sm" />
          {(medical || kind === 'photograph') && <>
            <input ref={captureInput} type="file" accept="image/jpeg,image/png" capture="environment" hidden onChange={e => {
              const captured = e.currentTarget.files?.[0];
              if (!captured) return;
              if (fileInput.current) fileInput.current.value = '';
              setFile(captured);
            }} />
            <button disabled={saving} type="button" className={button} onClick={() => captureInput.current?.click()}>
              <Camera className="mr-1 inline" size={16} aria-hidden /> Tomar foto
            </button>
          </>}
        </div>
        {file && <p className="break-words text-sm text-slate-700">Archivo seleccionado: {file.name}</p>}
        <p className="text-xs text-slate-600">
          {kind === 'photograph' ? 'JPG o PNG' : 'JPG, PNG o PDF'} hasta {limitLabel}. Revisa que corresponda al paciente abierto antes de incorporar.
        </p>
        <button type="submit" disabled={busy || saving || !file} className="rounded-lg bg-[#102b4c] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {saving ? 'Incorporando…' : 'Incorporar al expediente'}
        </button>
      </form>

      {notice && <p role="status" className="text-sm text-teal-800">{notice}</p>}
      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {error && !records.length && !busy && !saving && <button type="button" className={button} onClick={() => void loadPage(0)}>Actualizar lista</button>}
      {busy && <p role="status" className="text-sm text-slate-600">Cargando estudios…</p>}
      {!busy && !error && !records.length && <p className="text-sm text-slate-600">Aún no hay estudios anexados.</p>}

      {preview && <figure className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
        <figcaption className="flex items-center justify-between gap-2 text-sm font-semibold">
          <span>{preview.title}</span>
          <button type="button" className={button} aria-label="Cerrar vista previa" onClick={() => replacePreview(null)}><X size={16} aria-hidden /></button>
        </figcaption>
        <img className="mx-auto max-h-[65vh] max-w-full object-contain" alt="Vista del estudio seleccionado" src={preview.url} onError={() => {
          replacePreview(null);
          setError('No se pudo mostrar la imagen. Puedes descargar el archivo original.');
        }} />
      </figure>}

      {[...groups].map(([date, studies]) => <div key={date} className="space-y-2">
        <h4 className="text-sm font-semibold">{formatDate(date)}</h4>
        {studies.map(study => {
          const visit = visits.find(v => v.id === study.consultationId);
          const size = formatSize(study.sizeBytes);
          return <article key={study.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2">
            <div className="min-w-0 break-words">
              <p className="text-sm font-semibold">{study.label}</p>
              <p className="text-xs text-slate-600">{labelFor(study.kind)} · {size}{medical && study.storedSizeBytes && study.storedSizeBytes < study.sizeBytes ? ' → ' + formatSize(study.storedSizeBytes) + ' guardado' : ''}{study.consultationId ? ` · ${visit ? visitLabel(visit) : 'Consulta vinculada'}` : ''}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {study.mimeType !== 'application/pdf' && <button type="button" disabled={!!fileBusy} className={button} onClick={() => void getFile(study, 'preview')}>Ver imagen</button>}
              <button type="button" disabled={!!fileBusy} className={button} onClick={() => void getFile(study, 'download')}><Download className="mr-1 inline" size={16} aria-hidden /> Descargar original</button>
            </div>
            {!medical && canReviewRadiographs && study.kind === 'radiograph' && <div className="w-full">
              <DentalRadiographReviewPanel companyId={companyId} patientId={patientId} studyId={study.id} studyLabel={study.label} />
            </div>}
          </article>;
        })}
      </div>)}
      {nextOffset !== null && <button type="button" disabled={busy || saving} className={button} onClick={() => void loadPage(nextOffset)}>Ver más estudios</button>}
    </>}
  </section>;
}

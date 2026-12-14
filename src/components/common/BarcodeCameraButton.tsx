import React, { useEffect, useId, useRef, useState } from 'react';
import { barcodeMatchKey, observeCameraBarcode, type BarcodeObservation } from '../../domain/barcodeCamera';
import { Camera, Flashlight, ScanBarcode, X } from 'lucide-react';
import { createCameraBarcodeDecoder, type BarcodeFrameView } from './cameraBarcodeDecoder';

const liveViews: BarcodeFrameView[] = ['label', 'band', 'full'];

type CameraProps = {
  onScan: (code: string) => void;
  validateCode?: (code: string) => string | undefined;
  label?: string;
  disabled?: boolean;
};

function BarcodeCameraDialog({ onClose, onScan, validateCode }: Pick<CameraProps, 'onScan' | 'validateCode'> & { onClose: () => void }) {
  const labelId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const deliver = useRef(onScan);
  deliver.current = onScan;
  const validate = useRef(validateCode);
  validate.current = validateCode;
  const fileRef = useRef<HTMLInputElement>(null);
  const scanPhoto = useRef<((file: File) => Promise<void>) | null>(null);
  const toggleLight = useRef<(() => Promise<void>) | null>(null);
  const [message, setMessage] = useState('Abriendo la cámara…');
  const [canLight, setCanLight] = useState(false);
  const [light, setLight] = useState(false);
  const [checkingPhoto, setCheckingPhoto] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    const preview = videoRef.current;
    if (!dialog || !preview) return;
    dialog.showModal();
    let active = true;
    let lookingAtPhoto = false;
    let cameraPaused = false;
    let lightOn = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: Promise<unknown> | undefined;
    const decoder = createCameraBarcodeDecoder();
    void decoder.catch(() => {});
    const releaseCamera = () => {
      cameraPaused = true;
      clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      preview.srcObject = null;
      if (active) { setCanLight(false); setLight(false); }
    };
    const accept = (code: string) => {
      active = false;
      releaseCamera();
      deliver.current(code);
    };
    scanPhoto.current = async (file) => {
      if (!active || lookingAtPhoto) return;
      lookingAtPhoto = true;
      releaseCamera();
      setCheckingPhoto(true);
      setMessage('Leyendo el código de la foto…');
      const url = URL.createObjectURL(file);
      try {
        const photo = new Image();
        photo.src = url;
        await photo.decode();
        await pending;
        const decode = await decoder;
        if (!active) return;
        const candidates = new Map<string, string>();
        let rejection: string | undefined;
        for (const view of ['full', 'label', 'band'] as const) {
          const code = await decode(photo, view);
          if (!active) return;
          if (!code) continue;
          const reason = validate.current?.(code);
          if (reason) { rejection ??= reason; continue; }
          candidates.set(barcodeMatchKey(code), code);
        }
        if (candidates.size === 1) accept([...candidates.values()][0]);
        else if (candidates.size > 1) setMessage('Hay más de un código posible. Toma otra foto de una sola etiqueta.');
        else setMessage(rejection ?? 'No pude leer ese código. Toma otra foto con las barras completas y sin reflejo, o escribe el código.');
      } catch {
        if (active) setMessage('No pude abrir la foto. Puedes tomar otra o escribir el código.');
      } finally {
        URL.revokeObjectURL(url);
        lookingAtPhoto = false;
        if (active) setCheckingPhoto(false);
      }
    };

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setMessage('No puedo abrir la cámara aquí. Prueba con una foto o escribe el código.');
        return;
      }
      try {
        const decode = await decoder;
        if (!active || cameraPaused) return;
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (!active || cameraPaused) { releaseCamera(); return; }
        const track = stream.getVideoTracks()[0];
        const caps = track?.getCapabilities?.() as (MediaTrackCapabilities & { focusMode?: string[]; torch?: boolean }) | undefined;
        if (caps?.focusMode?.includes('continuous')) {
          void track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {});
        }
        if (caps?.torch) {
          setCanLight(true);
          toggleLight.current = async () => {
            try {
              await track.applyConstraints({ advanced: [{
                ...(caps.focusMode?.includes('continuous') ? { focusMode: 'continuous' } : {}),
                torch: !lightOn,
              } as MediaTrackConstraintSet] });
              lightOn = !lightOn;
              if (active && !cameraPaused) setLight(lightOn);
            } catch { if (active && !cameraPaused) setCanLight(false); }
          };
        }
        preview.srcObject = stream;
        await preview.play();
        if (!active || cameraPaused) return;
        setMessage('Acerca la etiqueta hasta que las barras se vean nítidas y completas.');
        let attempts = 0;
        let seen: BarcodeObservation | null = null;
        const scan = async () => {
          if (!active || cameraPaused) return;
          const code = await (pending = decode(preview, liveViews[attempts++ % liveViews.length])).catch(() => undefined);
          if (!active || cameraPaused) return;
          if (typeof code === 'string' && code) {
            const rejection = validate.current?.(code);
            if (rejection) { seen = null; setMessage(rejection); }
            else {
              const reading = observeCameraBarcode(seen, code, performance.now());
              seen = reading.next;
              if (reading.confirmed) { accept(code); return; }
              setMessage('Verificando el código. Mantén la etiqueta quieta.');
            }
          } else if (attempts === 14) setMessage('Si no lee, aleja un poco la etiqueta para enfocar, evita el reflejo o prueba usando una foto.');
          timer = setTimeout(() => void scan(), 220);
        };
        void scan();
      } catch (error) {
        if (!active || cameraPaused) return;
        releaseCamera();
        const name = error instanceof Error ? error.name : '';
        const reason = name === 'NotAllowedError' ? 'El navegador no dio permiso para usar la cámara.'
          : name === 'NotFoundError' ? 'No se encontró una cámara.' : 'No se pudo abrir la cámara.';
        setMessage(reason + ' Prueba con una foto o escribe el código.');
      }
    };
    const onVisibilityChange = () => {
      if (!document.hidden || !active || cameraPaused) return;
      releaseCamera();
      setMessage('La cámara se pausó. Puedes usar una foto o volver a abrir el escáner.');
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    void start();
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      scanPhoto.current = null;
      toggleLight.current = null;
      releaseCamera();
      dialog.close();
    };
  }, []);

  return (
    <dialog ref={dialogRef} aria-labelledby={labelId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      style={{ width: 'min(28rem, calc(100dvw - 1rem))', maxHeight: 'calc(100dvh - 1rem)' }}
      className="m-auto rounded-2xl bg-white p-4 text-slate-900 shadow-2xl backdrop:bg-slate-950/70">
      <div className="flex items-center justify-between gap-2">
        <h2 id={labelId} className="text-base font-bold">Escanear código con cámara</h2>
        <button type="button" onClick={onClose} aria-label="Cerrar escáner" className="flex min-h-10 min-w-10 items-center justify-center rounded-lg bg-slate-100">
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      <div className="relative mt-3 h-[min(42dvh,22rem)] overflow-hidden rounded-xl bg-slate-900">
        <video ref={videoRef} muted playsInline className="h-full w-full object-contain" />
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-8 top-1/2 border-t border-emerald-400" />
      </div>
      <p role="status" className="mt-3 text-sm text-slate-700">{message}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void scanPhoto.current?.(file);
          }} />
        <button type="button" disabled={checkingPhoto} onClick={() => fileRef.current?.click()}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-sm font-semibold text-indigo-800 disabled:opacity-50">
          <Camera className="h-4 w-4" aria-hidden="true" /> Usar foto
        </button>
        {canLight && <button type="button" aria-pressed={light} onClick={() => void toggleLight.current?.()}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm font-semibold">
          <Flashlight className="h-4 w-4" aria-hidden="true" /> Linterna
        </button>}
      </div>
    </dialog>
  );
}

export function BarcodeCameraButton({ onScan, validateCode, label = 'Escanear código con cámara', disabled }: CameraProps) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)} disabled={disabled} aria-label={label} title={label}
      className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100 disabled:opacity-50">
      <ScanBarcode className="h-5 w-5" aria-hidden="true" />
    </button>
    {open && <BarcodeCameraDialog validateCode={validateCode} onClose={() => setOpen(false)} onScan={code => {
      setOpen(false);
      onScan(code);
    }} />}
  </>;
}

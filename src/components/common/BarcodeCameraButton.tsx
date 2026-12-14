import React, { useEffect, useId, useRef, useState } from 'react';
import { ScanBarcode, X } from 'lucide-react';

type CameraProps = {
  onScan: (code: string) => void;
  label?: string;
  disabled?: boolean;
};

function BarcodeCameraDialog({ onClose, onScan }: { onClose: () => void; onScan: (code: string) => void }) {
  const labelId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const deliver = useRef(onScan);
  deliver.current = onScan;
  const [message, setMessage] = useState('Abriendo la cámara…');

  useEffect(() => {
    const dialog = dialogRef.current;
    const preview = videoRef.current;
    if (!dialog || !preview) return;
    dialog.showModal();
    let active = true;
    let stream: MediaStream | undefined;
    let stopReading: (() => void) | undefined;
    const stop = () => {
      active = false;
      const stopDecoder = stopReading;
      stopReading = undefined;
      stopDecoder?.();
      stream?.getTracks().forEach(track => track.stop());
      preview.srcObject = null;
    };
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setMessage('Este navegador no puede abrir la cámara aquí. Puedes escribir el código o usar un lector físico.');
        return;
      }
      try {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import('@zxing/browser'), import('@zxing/library'),
        ]);
        if (!active) return;
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        if (!active) { stop(); return; }
        const reader = new BrowserMultiFormatReader(new Map([
          [DecodeHintType.POSSIBLE_FORMATS, [
            BarcodeFormat.EAN_8, BarcodeFormat.EAN_13, BarcodeFormat.UPC_A,
            BarcodeFormat.CODE_128, BarcodeFormat.ITF,
          ]],
        ]), { delayBetweenScanAttempts: 200, delayBetweenScanSuccess: 500 });
        setMessage('Apunta al código de barras y mantén el teléfono quieto.');
        const controls = await reader.decodeFromStream(stream, preview, (result) => {
          const code = result?.getText();
          if (!active || !code) return;
          stop();
          deliver.current(code);
        });
        if (active) stopReading = () => controls.stop();
        else controls.stop();
      } catch (error) {
        if (!active) return;
        stop();
        const name = error instanceof Error ? error.name : '';
        const reason = name === 'NotAllowedError'
          ? 'El navegador no dio permiso para usar la cámara.'
          : name === 'NotFoundError' ? 'No se encontró una cámara.'
          : 'No se pudo abrir la cámara.';
        setMessage(reason + ' Puedes escribir el código o usar un lector físico.');
      }
    };
    const onVisibilityChange = () => {
      if (!document.hidden || !active) return;
      stop();
      setMessage('La cámara se cerró al salir de esta pantalla. Cierra el escáner y vuelve a abrirlo para reintentar.');
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    void start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stop();
      dialog.close();
    };
  }, []);

  return (
    <dialog ref={dialogRef} aria-labelledby={labelId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto w-[calc(100%-1rem)] max-w-md rounded-2xl bg-white p-4 text-slate-900 shadow-2xl backdrop:bg-slate-950/70">
      <div className="flex items-center justify-between gap-2">
        <h2 id={labelId} className="text-base font-bold">Escanear código con cámara</h2>
        <button type="button" onClick={onClose} aria-label="Cerrar escáner" className="flex min-h-10 min-w-10 items-center justify-center rounded-lg bg-slate-100">
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      <div className="relative mt-3 aspect-video overflow-hidden rounded-xl bg-slate-900">
        <video ref={videoRef} muted playsInline className="h-full w-full object-contain" />
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-8 top-1/2 border-t border-emerald-400" />
      </div>
      <p role="status" className="mt-3 text-sm text-slate-700">{message}</p>
    </dialog>
  );
}

export function BarcodeCameraButton({ onScan, label = 'Escanear código con cámara', disabled }: CameraProps) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)} disabled={disabled} aria-label={label} title={label}
      className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100 disabled:opacity-50">
      <ScanBarcode className="h-5 w-5" aria-hidden="true" />
    </button>
    {open && <BarcodeCameraDialog onClose={() => setOpen(false)} onScan={code => {
      setOpen(false);
      onScan(code);
    }} />}
  </>;
}

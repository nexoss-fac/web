import { useEffect, useRef, useState } from 'react';
import { productionLotCodes, eligibleLabelLots, formatProductionLabelDate } from '../../domain/productionLotCode';
import { getTodayVenezuela } from '../../utils/dateUtils';
import { printCanvasToMxw01 } from '../../utils/mxw01Bluetooth';

type Output = { id: string; name: string };
type Label = { title: string; code: string; expiry: string; made: string | null };
type ThermalHeight = 20 | 25;
type ThermalWidth = 36 | 40;

function makeLabel(label: Label, height: ThermalHeight, width: ThermalWidth = 40) {
  const scale = 300 / 25.4;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo preparar la etiqueta en este navegador.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const line = (value: string, relativeY: number, preferredSize: number) => {
    let size = preferredSize;
    do { ctx.font = `bold ${size}px Arial, sans-serif`; size--; }
    while (ctx.measureText(value).width > canvas.width - 6 * scale && size >= (width === 36 ? 14 : 18));
    if (ctx.measureText(value).width > canvas.width - 4 * scale) throw new Error('El texto no cabe en este formato.');
    ctx.fillText(value, canvas.width / 2, canvas.height * relativeY);
  };
  line(label.title, label.made ? .15 : .20, 33);
  ctx.fillRect(Math.round(3 * scale), Math.round(canvas.height * (label.made ? .27 : .34)), Math.round((width - 6) * scale), 2);
  line('LOTE ' + label.code, label.made ? .41 : .51, 30);
  if (label.made) line('ELAB. ' + label.made, .60, 29);
  line('VENCE ' + label.expiry, label.made ? .83 : .79, 45);
  return canvas;
}

function makeBluetoothLabel(label: Label, height: ThermalHeight, width: ThermalWidth) {
  const artwork = makeLabel(label, height, width);
  if (width === 40) return artwork;

  // Keep the nominal 40-mm input so the MXW01 driver preserves the existing
  // vertical scale. Center the 36-mm artwork in that fixed-width raster.
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(40 * 300 / 25.4);
  canvas.height = artwork.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo preparar la etiqueta en este navegador.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(artwork, Math.round((canvas.width - artwork.width) / 2), 0);
  return canvas;
}

export function ProductionLabelModal({ companyId, product, onClose, enableBluetooth = false }: {
  companyId: string; product: Output; onClose: () => void; enableBluetooth?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [lots, setLots] = useState<ReturnType<typeof eligibleLabelLots>>([]);
  const [lotId, setLotId] = useState('');
  const [height, setHeight] = useState<ThermalHeight>(25);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copies, setCopies] = useState('1');
  const [bluetoothStatus, setBluetoothStatus] = useState('');
  const [bluetoothBusy, setBluetoothBusy] = useState(false);
  const bluetoothAbort = useRef<AbortController | null>(null);
  useEffect(() => () => bluetoothAbort.current?.abort(), []);
  const close = () => {
    bluetoothAbort.current?.abort();
    onClose();
  };
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/production/multi-presentation', {
      headers: { 'X-Company-Id': companyId }, signal: controller.signal, cache: 'no-store',
    }).then(async r => {
      if (!r.ok) throw new Error('No se pudieron consultar los lotes de esta empresa.');
      const data = await r.json();
      if (!Array.isArray(data.batches)) throw new Error('No se pudo leer la lista de lotes.');
      if (!controller.signal.aborted) setLots(eligibleLabelLots(data.batches, product.id, getTodayVenezuela()));
    }).catch(e => {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'No se pudieron consultar los lotes.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [companyId, product.id]);

  const selected = lots.find(b => b.id === lotId);
  const showMade = companyId === 'd20b38eb-6cea-4b5f-85f1-b89b084e3a44';
  const documentWidth: ThermalWidth = showMade ? 36 : 40;
  const made = showMade ? formatProductionLabelDate(selected?.produced_on) : null;
  const missingMade = Boolean(selected && showMade && !made);
  const label = selected && !missingMade && eligibleLabelLots([selected], product.id, getTodayVenezuela()).length
    ? {
      title: selected.data.outputs.find(o => o.id === product.id)?.name || product.name,
      code: productionLotCodes(selected.batch_code, selected.data.outputs).get(product.id) || '',
      expiry: selected.expires_on.split('-').reverse().join('/'), made,
    } : undefined;
  const print = (download: boolean) => {
    if (!label?.code) return;
    setError('');
    try {
      const url = makeLabel(label, height, documentWidth).toDataURL('image/png');
      if (download) {
        const a = document.createElement('a');
        a.href = url; a.download = `${label.code}-${documentWidth}x${height}-mm.png`; a.click();
        return;
      }
      const win = window.open('', '_blank');
      if (!win) throw new Error('Permite ventanas emergentes para imprimir o descarga el PNG.');
      win.opener = null;
      const doc = win.document;
      doc.title = 'Etiqueta térmica';
      const style = doc.createElement('style');
      style.textContent = `@page {size:${documentWidth}mm ${height}mm;margin:0} html,body{margin:0;padding:0} img{display:block;width:${documentWidth}mm;height:${height}mm}`;
      doc.head.append(style);
      const img = doc.createElement('img');
      img.alt = 'Etiqueta de lote';
      img.onload = () => { win.focus(); win.print(); };
      img.onerror = () => { win.close(); setError('No se pudo abrir la etiqueta en la ventana de impresión. Descarga el PNG.'); };
      doc.body.replaceChildren(img);
      img.src = url;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo preparar la etiqueta.');
    }
  };

  const copyCount = Number(copies);
  const canSend = Boolean(label?.code) && Number.isInteger(copyCount) && copyCount >= 1 && copyCount <= 100;
  const printBluetooth = async () => {
    if (!enableBluetooth || !label?.code || !canSend || bluetoothAbort.current) return;
    const controller = new AbortController();
    bluetoothAbort.current = controller;
    setError('');
    setBluetoothStatus('Conectando con la impresora…');
    setBluetoothBusy(true);
    try {
      await printCanvasToMxw01(makeBluetoothLabel(label, height, documentWidth), copyCount, controller.signal, (completed, total) =>
        setBluetoothStatus(`Enviadas ${completed} de ${total} etiquetas…`));
      setBluetoothStatus(`Etiquetas enviadas a la impresora: ${copyCount}.`);
    } catch (e) {
      if (controller.signal.aborted) setBluetoothStatus('Envío detenido. Revisa cuántas etiquetas salieron antes de reintentar.');
      else {
        setBluetoothStatus('');
        setError(e instanceof Error ? e.message : 'No se pudo enviar la etiqueta por Bluetooth.');
      }
    } finally {
      bluetoothAbort.current = null;
      setBluetoothBusy(false);
    }
  };

  return <dialog ref={ref} onCancel={e=>{ e.preventDefault(); close(); }} aria-labelledby="production-label-title"
    className="m-auto w-[min(94vw,30rem)] rounded-2xl bg-white p-5 text-slate-900 shadow-xl backdrop:bg-black/50">
    <div className="space-y-4">
      <h2 id="production-label-title" className="text-lg font-bold">Imprimir etiqueta de lote</h2>
      <p className="text-sm">{product.name}</p>
      {loading&&<p role="status">Cargando lotes…</p>}
      {!loading&&!lots.length&&!error&&<p>No hay lotes liberados y vigentes para esta presentación.</p>}
      {lots.length>0&&<div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-bold">Lote
          <select className="mt-1 w-full rounded border p-2" value={lotId} disabled={bluetoothBusy} onChange={e=>setLotId(e.target.value)}>
            <option value="">Selecciona el lote físico</option>
            {lots.map(b=><option key={b.id} value={b.id}>{b.batch_code}</option>)}
          </select>
        </label>
        <label className="text-sm font-bold">Papel térmico
          <select className="mt-1 w-full rounded border p-2" value={height} disabled={bluetoothBusy} onChange={e=>setHeight(e.target.value==='20'?20:25)}>
            <option value={25}>{documentWidth} × 25 mm</option><option value={20}>{documentWidth} × 20 mm</option>
          </select>
        </label>
      </div>}
      {label&&<div className="rounded border bg-slate-50 p-3 text-center font-mono text-sm">
        <p>LOTE {label.code}</p>{label.made&&<p>ELAB. {label.made}</p>}<p>VENCE {label.expiry}</p>
      </div>}
      {enableBluetooth&&label&&<label className="block text-sm font-bold">Copias por Bluetooth
        <input type="number" min={1} max={100} step={1} value={copies} disabled={bluetoothBusy}
          onChange={e=>setCopies(e.target.value)} className="ml-2 w-20 rounded border p-2" />
      </label>}
      {bluetoothStatus&&<p role="status" className="text-sm">{bluetoothStatus}</p>}
      {missingMade&&<p role="alert" className="text-sm text-rose-700">Este lote no tiene una fecha de elaboración válida para imprimir.</p>}
      {error&&<p role="alert" className="text-sm text-rose-700">{error}</p>}
      <p className="text-xs text-slate-600">Imprime a tamaño real (100 %). Para varias copias, usa el número de copias de la impresora. El PNG se puede importar al editor de etiquetas.</p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="rounded border px-3 py-2" onClick={close}>Cerrar</button>
        <button type="button" className="rounded border px-3 py-2 disabled:opacity-40" disabled={!label?.code || bluetoothBusy} onClick={()=>print(true)}>Descargar PNG</button>
        <button type="button" className="rounded bg-indigo-700 px-3 py-2 font-bold text-white disabled:opacity-40" disabled={!label?.code || bluetoothBusy} onClick={()=>print(false)}>Imprimir</button>
        {enableBluetooth && (bluetoothBusy
          ? <button type="button" className="rounded border px-3 py-2" onClick={()=>bluetoothAbort.current?.abort()}>Detener envío</button>
          : <button type="button" className="rounded bg-indigo-700 px-3 py-2 font-bold text-white disabled:opacity-40"
              disabled={!canSend} onClick={()=>void printBluetooth()}>Imprimir por Bluetooth</button>)}

      </div>
    </div>
  </dialog>;
}

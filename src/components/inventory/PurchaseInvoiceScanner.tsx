import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, FileText, Loader2, Plus, ScanLine, Share2, Trash2, Upload, X } from 'lucide-react';
import { BarcodeCameraButton } from '../common/BarcodeCameraButton';
import { allocateLandedFreight, normalizeLandedFreight } from '../../domain/purchaseLandedCost';
import { findProductsByBarcode } from '../../domain/barcodeCamera';
import { useStore } from '../../context/StoreContext';
import type { ShoeProduct } from '../../types';
import { getSaleDateKey, getTodayVenezuela } from '../../utils/dateUtils';
import { resolveIndustryTemplate } from '../../domain/companyIndustries';
import { InvoiceImageShareDialog, type InvoiceImageShare } from '../common/InvoiceImageShareDialog';
import { isShareableInvoiceFile, prepareInvoiceShareImages } from '../../utils/invoiceShareImages';

type InvoiceLine = {
  description: string; sku: string; barcode: string; quantity: number; unit: string;
  unitCost: number; discount: number; taxableBase: number; taxRate: number; taxAmount: number;
  lineTotal: number; inventoryClassification: string; confidence: string;
};
type InvoiceDraft = {
  documentType: string; supplierName: string; supplierTaxId: string; invoiceNumber: string;
  controlNumber: string; issueDate: string; currency: 'USD' | 'VES' | ''; exchangeRate: number;
  subtotal: number; discountTotal: number; taxableBase: number; exemptBase: number; taxTotal: number;
  grandTotal: number; lines: InvoiceLine[]; confidence: string; warnings: string[]; sourceModel: string;
};
type Mapping = { productId: string; unitFactor: string };
const blankLine = (): InvoiceLine => ({
  description: '', sku: '', barcode: '', quantity: 0, unit: '', unitCost: 0, discount: 0,
  taxableBase: 0, taxRate: 0, taxAmount: 0, lineTotal: 0,
  inventoryClassification: 'Por clasificar', confidence: 'baja',
});
const numberValue = (value: string) => Number(value) || 0;
const normalize = (value: string) => value.trim().toLocaleLowerCase('es');

function suggestedProduct(line: InvoiceLine, products: ShoeProduct[]): string {
  const code = normalize(line.sku || line.barcode);
  if (code) {
    const exact = products.filter((product) => normalize(product.sku || '') === code);
    if (exact.length === 1) return exact[0].id;
  }
  const name = normalize(line.description);
  if (name) {
    const exact = products.filter((product) => normalize(product.nombre || '') === name);
    if (exact.length === 1) return exact[0].id;
  }
  return '';
}

type PurchaseInvoiceScannerProps = { onClose: () => void; onConfirmed: () => Promise<void> | void; landedFreightEnabled?: boolean };

export const PurchaseInvoiceScanner: React.FC<PurchaseInvoiceScannerProps> = (props) => {
  const { activeCompanyId } = useStore();
  // Never carry a local attachment or a prepared image across companies.
  return activeCompanyId ? <PurchaseInvoiceScannerSession key={activeCompanyId} {...props} /> : null;
};

function PurchaseInvoiceScannerSession({ onClose, onConfirmed, landedFreightEnabled = false }: PurchaseInvoiceScannerProps) {
  const { products, exchangeRate, historicalRates, sales, expenses } = useStore();
  const industryKey = resolveIndustryTemplate(localStorage.getItem('nexoss_active_company_industry'));
  const isSingleMerchandiseFlow = industryKey === 'footwear';
  const fileRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const fileName = selectedFile?.name || '';
  const scanOnSelection = useRef(true);
  const revision = useRef(0);
  const scanRequest = useRef<AbortController | null>(null);
  const [shareValue, setShareValue] = useState<InvoiceImageShare | null>(null);
  const [preparingShare, setPreparingShare] = useState(false);
  const [shareError, setShareError] = useState('');
  const [draft, setDraft] = useState<InvoiceDraft | null>(null);
  const [mappings, setMappings] = useState<Mapping[]>([]);
  const [barcodeStatus, setBarcodeStatus] = useState<{ index: number; message: string } | null>(null);
  const [rate, setRate] = useState(String(exchangeRate || ''));
  const [freightAmount, setFreightAmount] = useState('');
  const [freightCarrier, setFreightCarrier] = useState('');
  const [freightReference, setFreightReference] = useState('');
  const freightPreview = useMemo(() => {
    if (!draft || !freightAmount || Number(freightAmount) === 0) return [];
    try { return allocateLandedFreight(draft.lines, Number(freightAmount)); }
    catch { return []; }
  }, [draft, freightAmount]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => () => {
    revision.current++;
    scanRequest.current?.abort();
  }, []);

  const activeProducts = useMemo(() => products.filter((product) => product.activo !== false), [products]);
  const getKnownRateForDate = (date: string): number => {
    if (!date) return 0;
    const key = getSaleDateKey(date);
    if (key === getTodayVenezuela() && exchangeRate > 0) return exchangeRate;
    if (Number(historicalRates[key] || 0) > 0) return Number(historicalRates[key]);
    const sale = sales.find((item) => item.fecha && getSaleDateKey(item.fecha) === key && Number(item.tasa_cambio) > 0);
    if (sale) return Number(sale.tasa_cambio);
    const expense = expenses.find((item) => item.fecha && getSaleDateKey(item.fecha) === key && Number(item.tasa_cambio) > 0);
    if (expense) return Number(expense.tasa_cambio);
    const previous = Object.keys(historicalRates).filter((item) => item <= key).sort().pop();
    return previous && Number(historicalRates[previous] || 0) > 0 ? Number(historicalRates[previous]) : 0;
  };
  const updateHeader = (field: keyof InvoiceDraft, value: any) => setDraft((current) => current ? { ...current, [field]: value } : current);
  const updateLine = (index: number, field: keyof InvoiceLine, value: any) => setDraft((current) => {
    if (!current) return current;
    const lines = current.lines.map((line, i) => i === index ? { ...line, [field]: value } : line);
    return { ...current, lines };
  });
  const updateMapping = (index: number, field: keyof Mapping, value: string) => setMappings((current) =>
    current.map((mapping, i) => i === index ? { ...mapping, [field]: value } : mapping)
  );

  const selectProductByCamera = (index: number, code: string) => {
    const matches = findProductsByBarcode(activeProducts, code);
    if (matches.length !== 1) {
      setBarcodeStatus({ index, message: matches.length > 1
        ? 'Este código corresponde a varios productos. Selecciona el correcto.'
        : `No hay un producto con el código ${code}. Puedes elegirlo manualmente.` });
      return;
    }
    updateMapping(index, 'productId', matches[0].id);
    setBarcodeStatus({ index, message: `Producto seleccionado: ${matches[0].nombre} · SKU ${matches[0].sku}` });
  };

  const resetDocument = () => {
    setBarcodeStatus(null);
    revision.current++;
    scanRequest.current?.abort();
    scanRequest.current = null;
    setError(''); setSuccess(''); setDraft(null); setMappings([]);
    setSelectedFile(null); setLoading(false);
    setFreightAmount(''); setFreightCarrier(''); setFreightReference('');
    setShareValue(null); setPreparingShare(false); setShareError('');
  };

  const readFile = async (file: File, scan: boolean) => {
    resetDocument();
    if (!isShareableInvoiceFile(file)) {
      setError('Selecciona un JPG, PNG, WebP o PDF no vacío de hasta 18 MB.');
      return;
    }
    setSelectedFile(file);
    if (!scan) return;
    const currentRevision = revision.current;
    const controller = new AbortController();
    scanRequest.current = controller;
    setLoading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('No se pudo leer el archivo.'));
        reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
        reader.readAsDataURL(file);
      });
      if (currentRevision !== revision.current) return;
      const response = await fetch('/api/purchases/scan-invoice', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ documentBase64: dataUrl }),
      });
      const payload = await response.json();
      if (currentRevision !== revision.current) return;
      if (!response.ok || !payload.success) throw new Error(payload.error || 'No se pudo analizar el documento.');
      const scannedDraft = payload.draft as InvoiceDraft;
      // Calzado opera con un único inventario de mercancía: la IA no debe
      // introducir clasificaciones de fabricación en este tenant.
      const next: InvoiceDraft = isSingleMerchandiseFlow
        ? { ...scannedDraft, lines: scannedDraft.lines.map((line) => ({ ...line, inventoryClassification: 'Mercancía' })) }
        : scannedDraft;
      setDraft(next);
      const historicalRate = next.issueDate ? getKnownRateForDate(next.issueDate) : 0;
      setRate(historicalRate > 0 ? String(historicalRate) : '');
      setMappings(next.lines.map((line) => ({ productId: suggestedProduct(line, activeProducts), unitFactor: '' })));
    } catch (cause) {
      if (currentRevision === revision.current) {
        setError(cause instanceof Error ? cause.message : 'No se pudo analizar el documento.');
      }
    } finally {
      if (currentRevision === revision.current) {
        scanRequest.current = null;
        setLoading(false);
      }
    }
  };

  const openFilePicker = (scan: boolean) => {
    scanOnSelection.current = scan;
    fileRef.current?.click();
  };

  const prepareShare = async () => {
    if (!selectedFile || preparingShare) return;
    const currentRevision = revision.current;
    setPreparingShare(true);
    setShareError('');
    try {
      const files = await prepareInvoiceShareImages(selectedFile, 'factura-de-compra');
      if (currentRevision !== revision.current) return;
      setShareValue({files, message: 'Hola, te comparto la imagen de la factura de compra.'});
    } catch (cause) {
      if (currentRevision === revision.current) {
        setShareError(cause instanceof Error ? cause.message : 'No se pudo preparar la imagen de la factura.');
      }
    } finally {
      if (currentRevision === revision.current) setPreparingShare(false);
    }
  };

  const confirm = async () => {
    if (!draft) return;
    setError(''); setSuccess('');
    if (draft.documentType !== 'factura') return setError('Solo se puede confirmar una factura. Las notas de entrega y otros documentos requieren un proceso distinto.');
    if (!draft.supplierName.trim() || !draft.supplierTaxId.trim() || !(draft.invoiceNumber.trim() || draft.controlNumber.trim())) {
      return setError('Completa el proveedor, su RIF y el número de factura o control.');
    }
    if (!draft.currency || !(Number(rate) > 0)) return setError('Confirma la moneda y la tasa BCV de la fecha de la factura.');
    if (draft.lines.some((line, index) => !mappings[index]?.productId || !(Number(mappings[index]?.unitFactor) > 0))) {
      return setError('Relaciona cada renglón con un producto existente e indica su factor de conversión a la unidad del inventario. No se asume una conversión 1:1.');
    }
    if (draft.lines.some((line) => !line.description.trim() || !(line.quantity > 0) || !(line.unitCost > 0) || !line.unit || (!isSingleMerchandiseFlow && line.inventoryClassification === 'Por clasificar'))) {
      return setError(isSingleMerchandiseFlow ? 'Completa descripción, cantidad, unidad y costo de cada renglón.' : 'Completa descripción, cantidad, unidad, costo y clasificación de cada renglón.');
    }
    let landedFreight = null;
    if (isSingleMerchandiseFlow && landedFreightEnabled && freightAmount.trim() && Number(freightAmount) !== 0) {
      try {
        landedFreight = normalizeLandedFreight({ amount: Number(freightAmount), carrier: freightCarrier, reference: freightReference });
        allocateLandedFreight(draft.lines, landedFreight!.amount);
      } catch (cause) {
        return setError(cause instanceof Error ? cause.message : 'Revisa el flete.');
      }
    }
    setSaving(true);
    try {
      const response = await fetch('/api/purchases/confirm', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ draft, mappings: mappings.map((item) => ({ productId: item.productId, unitFactor: Number(item.unitFactor) })), exchangeRate: Number(rate), ...(landedFreight ? { landedFreight } : {}) }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.success) throw new Error(payload.error || 'No se pudo confirmar la compra.');
      setSuccess('Compra registrada. El inventario y el asiento contable se actualizaron.');
      await onConfirmed();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo confirmar la compra.');
    } finally {
      setSaving(false);
    }
  };

  const addLine = () => {
    setDraft((current) => current ? { ...current, lines: [...current.lines, blankLine()] } : current);
    setMappings((current) => [...current, { productId: '', unitFactor: '' }]);
  };
  const removeLine = (index: number) => {
    setBarcodeStatus(null);
    setDraft((current) => current ? { ...current, lines: current.lines.filter((_, i) => i !== index) } : current);
    setMappings((current) => current.filter((_, i) => i !== index));
  };

  return (
    <div className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-sm flex items-start justify-center p-2 sm:p-5 overflow-y-auto">
      <section inert={Boolean(shareValue)} className="w-full max-w-6xl bg-white rounded-2xl shadow-2xl my-2 overflow-hidden">
        <header className="sticky top-0 z-10 bg-slate-900 text-white px-4 sm:px-6 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/20 flex items-center justify-center"><ScanLine className="w-5 h-5 text-indigo-300" /></div>
            <div><h2 className="font-bold text-base">Registrar factura de compra</h2><p className="text-xs text-slate-300">Escaneo con IA · revisión · actualización controlada del inventario</p></div>
          </div>
          <button type="button" onClick={onClose} className="p-2 rounded-lg hover:bg-white/10" aria-label="Cerrar"><X className="w-5 h-5" /></button>
        </header>

        <div className="p-4 sm:p-6 space-y-5">
          {!draft && (
            <div className="border-2 border-dashed border-indigo-200 rounded-2xl bg-indigo-50/50 p-6 sm:p-10 text-center">
              <FileText className="w-10 h-10 text-indigo-500 mx-auto mb-3" />
              <h3 className="font-bold text-slate-800">Carga la factura del proveedor</h3>
              <p className="text-sm text-slate-500 mt-1">Fotografía, imagen o PDF. La IA extrae los datos y no registra nada hasta que revises y confirmes.</p>
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void readFile(file, scanOnSelection.current); event.currentTarget.value = ''; }} />
              <button type="button" onClick={() => openFilePicker(true)} disabled={loading} className="mt-5 inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm disabled:opacity-50">
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                {loading ? 'Analizando documento…' : 'Seleccionar factura'}
              </button>
              <button type="button" onClick={() => openFilePicker(false)} disabled={loading}
                className="mt-3 sm:ml-2 inline-flex items-center justify-center gap-2 rounded-xl border border-indigo-200 bg-white px-4 py-3 text-sm font-semibold text-indigo-700 disabled:opacity-50">
                Elegir archivo solo para compartir
              </button>
              {fileName && <p className="text-xs text-slate-500 mt-3">{fileName}</p>}
            </div>
          )}

          {selectedFile && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 p-3">
              <button type="button" onClick={() => void prepareShare()} disabled={preparingShare || saving}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {preparingShare ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}
                {preparingShare ? 'Preparando imagen…' : 'Compartir imagen por WhatsApp'}
              </button>
              <span className="text-xs text-slate-500">Usa el archivo original de esta pantalla. No registra la compra.</span>
              {shareError && <p role="alert" className="w-full text-sm text-rose-700">{shareError}</p>}
            </div>
          )}

          {draft && <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><p className="font-bold text-slate-900">Documento extraído: {fileName}</p><p className="text-xs text-slate-500">Verifica todos los campos. La lectura de IA puede contener errores.</p></div>
              <button type="button" onClick={resetDocument} disabled={saving} className="text-xs font-semibold text-indigo-700 hover:underline">Cambiar documento</button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="text-xs font-semibold text-slate-600">Tipo de documento<select value={draft.documentType} onChange={(e) => updateHeader('documentType', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"><option value="factura">Factura</option><option value="nota_entrega">Nota de entrega</option><option value="otro">Otro</option></select></label>
              <label className="text-xs font-semibold text-slate-600">Proveedor<input value={draft.supplierName} onChange={(e) => updateHeader('supplierName', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-600">RIF del proveedor<input value={draft.supplierTaxId} onChange={(e) => updateHeader('supplierTaxId', e.target.value.toUpperCase())} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-600">N.º de factura<input value={draft.invoiceNumber} onChange={(e) => updateHeader('invoiceNumber', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-600">N.º de control<input value={draft.controlNumber} onChange={(e) => updateHeader('controlNumber', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-600">Fecha de emisión<input type="date" value={draft.issueDate} onChange={(e) => { updateHeader('issueDate', e.target.value); const historicalRate = getKnownRateForDate(e.target.value); setRate(historicalRate > 0 ? String(historicalRate) : ''); }} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-600">Moneda<select value={draft.currency} onChange={(e) => updateHeader('currency', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"><option value="">Seleccionar</option><option value="USD">USD</option><option value="VES">Bolívares (VES)</option></select></label>
              <label className="text-xs font-semibold text-slate-600">Tasa BCV de la fecha<input type="number" min="0" step="0.0001" value={rate} onChange={(e) => setRate(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" /></label>
            </div>

            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 flex items-center justify-between gap-2"><div><h3 className="font-bold text-sm text-slate-800">Renglones de la factura</h3><p className="text-xs text-slate-500">Relaciona cada renglón con un producto existente.</p></div><button type="button" onClick={addLine} className="inline-flex items-center gap-1 text-xs font-bold text-indigo-700"><Plus className="w-4 h-4" /> Agregar línea</button></div>
              <div className="divide-y divide-slate-200">
                {draft.lines.map((line, index) => (
                  <div key={index} className="p-4 space-y-3">
                    <div className="flex items-center justify-between"><span className="text-xs font-bold text-slate-500">Renglón {index + 1}</span><button type="button" onClick={() => removeLine(index)} className="p-1 text-rose-500 hover:bg-rose-50 rounded" aria-label="Eliminar renglón"><Trash2 className="w-4 h-4" /></button></div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                      <label className="text-[11px] font-semibold text-slate-600 sm:col-span-2">Descripción<input value={line.description} onChange={(e) => updateLine(index, 'description', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs" /></label>
                      <label className="text-[11px] font-semibold text-slate-600">SKU / código<input value={line.sku} onChange={(e) => updateLine(index, 'sku', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs" /></label>
                      {!isSingleMerchandiseFlow && <label className="text-[11px] font-semibold text-slate-600">Clasificación<select value={line.inventoryClassification} onChange={(e) => updateLine(index, 'inventoryClassification', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs"><option>Por clasificar</option><option>Materia prima</option><option>Mercancía</option><option>Productos en proceso</option><option>Productos terminados</option></select></label>}{isSingleMerchandiseFlow && <p className="text-[11px] text-slate-500">Clasificación aplicada automáticamente: Mercancía.</p>}
                      <label className="text-[11px] font-semibold text-slate-600">Cantidad facturada<input type="number" min="0" step="0.001" value={line.quantity || ''} onChange={(e) => updateLine(index, 'quantity', numberValue(e.target.value))} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs" /></label>
                      <label className="text-[11px] font-semibold text-slate-600">Unidad facturada<input value={line.unit} onChange={(e) => updateLine(index, 'unit', e.target.value)} placeholder="caja, paquete, litro…" className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs" /></label>
                      <label className="text-[11px] font-semibold text-slate-600">Costo por unidad<input type="number" min="0" step="0.0001" value={line.unitCost || ''} onChange={(e) => updateLine(index, 'unitCost', numberValue(e.target.value))} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs" /></label>
                      <label className="text-[11px] font-semibold text-slate-600">Descuento<input type="number" min="0" step="0.01" value={line.discount || 0} onChange={(e) => updateLine(index, 'discount', numberValue(e.target.value))} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs" /></label>
                      <label className="text-[11px] font-semibold text-slate-600">Base imponible<input type="number" min="0" step="0.01" value={line.taxableBase || 0} onChange={(e) => updateLine(index, 'taxableBase', numberValue(e.target.value))} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs" /></label>
                      <label className="text-[11px] font-semibold text-slate-600">IVA %<input type="number" min="0" step="0.01" value={line.taxRate || 0} onChange={(e) => updateLine(index, 'taxRate', numberValue(e.target.value))} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs" /></label>
                      <label className="text-[11px] font-semibold text-slate-600">IVA del renglón<input type="number" min="0" step="0.01" value={line.taxAmount || 0} onChange={(e) => updateLine(index, 'taxAmount', numberValue(e.target.value))} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs" /></label>
                      <label className="text-[11px] font-semibold text-slate-600">Total del renglón<input type="number" min="0" step="0.01" value={line.lineTotal || 0} onChange={(e) => updateLine(index, 'lineTotal', numberValue(e.target.value))} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs" /></label>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg bg-indigo-50/60 border border-indigo-100 p-3">
                      <div className="sm:col-span-2">
                      <div className="flex items-end gap-2">
                      <label className="min-w-0 flex-1 text-[11px] font-bold text-indigo-900">Producto del inventario<select value={mappings[index]?.productId || ''} onChange={(e) => { setBarcodeStatus(null); updateMapping(index, 'productId', e.target.value); }} className="mt-1 w-full rounded-lg border border-indigo-200 bg-white p-2 text-xs"><option value="">Selecciona producto (obligatorio)</option>{activeProducts.map((product) => <option key={product.id} value={product.id}>{product.nombre} · SKU {product.sku} · stock {product.stock}</option>)}</select></label>
                      <BarcodeCameraButton label={`Escanear producto del renglón ${index + 1}`} disabled={saving}
                        onScan={code => selectProductByCamera(index, code)} />
                      </div>
                      {barcodeStatus?.index === index && <p role="status" className="mt-1 text-[11px] text-slate-700">{barcodeStatus.message}</p>}
                      </div>
                      <label className="text-[11px] font-bold text-indigo-900">Factor a unidad de inventario<input type="number" min="0.0001" step="0.0001" value={mappings[index]?.unitFactor || ''} onChange={(e) => updateMapping(index, 'unitFactor', e.target.value)} placeholder="Ej.: 12 unidades por caja" className="mt-1 w-full rounded-lg border border-indigo-200 bg-white p-2 text-xs" /><span className="block mt-1 font-normal text-indigo-700">Cuántas unidades de inventario ingresan por cada {line.unit || 'unidad facturada'} de la factura. Entrada: {mappings[index]?.unitFactor && line.quantity > 0 ? (line.quantity * Number(mappings[index].unitFactor)).toLocaleString('es-VE') : '—'} unidades.</span></label>
                    </div>
                  </div>
                ))}
                {!draft.lines.length && <p className="p-6 text-center text-sm text-slate-500">No hay renglones. Agrega uno para continuar.</p>}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              {([
                ['subtotal','Subtotal'],['discountTotal','Descuentos'],['taxableBase','Base gravable'],
                ['exemptBase','Base exenta'],['taxTotal','IVA total'],['grandTotal','Total factura'],
              ] as [keyof InvoiceDraft,string][]).map(([field,label]) => (
                <label key={field} className="text-[11px] font-semibold text-slate-600">{label}<input type="number" min="0" step="0.01" value={Number(draft[field] || 0)} onChange={(e) => updateHeader(field, numberValue(e.target.value))} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm font-bold" /></label>
              ))}
            </div>
            {isSingleMerchandiseFlow && landedFreightEnabled && <section className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-3">
              <div><h3 className="text-sm font-bold text-indigo-900">Flete y costo de adquisición</h3>
                <p className="text-xs text-slate-600">Flete documentado por separado, en la misma moneda de la factura, sin IVA recuperable. Si está incluido en la factura del proveedor, no lo repitas.</p></div>
              <div className="grid gap-2 sm:grid-cols-3">
                <label className="text-xs font-semibold">Flete adicional ({draft.currency === 'USD' ? 'USD' : 'Bs'})<input type="number" min="0" step="0.01" value={freightAmount} onChange={e=>setFreightAmount(e.target.value)} disabled={saving} className="mt-1 w-full rounded-lg border p-2 text-sm bg-white" placeholder="0,00"/></label>
                <label className="text-xs font-semibold">Transportista<input value={freightCarrier} maxLength={180} onChange={e=>setFreightCarrier(e.target.value)} disabled={saving} className="mt-1 w-full rounded-lg border p-2 text-sm bg-white"/></label>
                <label className="text-xs font-semibold">N.º comprobante del flete<input value={freightReference} maxLength={100} onChange={e=>setFreightReference(e.target.value)} disabled={saving} className="mt-1 w-full rounded-lg border p-2 text-sm bg-white"/></label>
              </div>
              {Number(freightAmount)>0 && <div className="text-xs space-y-1">
                <p className="font-semibold">Distribución proporcional al valor de la mercancía sin IVA</p>
                {freightPreview.length ? draft.lines.map((line,index)=>{
                  const quantity = line.quantity * Number(mappings[index]?.unitFactor);
                  const unitLanded = quantity > 0 ? (line.lineTotal-line.taxAmount+freightPreview[index])/quantity : NaN;
                  return <div key={index} className="flex flex-wrap justify-between gap-1 border-t border-indigo-100 py-1"><span>{line.description || 'Renglón '+(index+1)}</span><span>Flete: {freightPreview[index].toFixed(2)} · costo unitario: {Number.isFinite(unitLanded)?unitLanded.toFixed(4):'—'}</span></div>;
                }) : <p>Revisa el valor de los renglones para calcular el reparto.</p>}
                <p className="font-bold">Factura + flete: {(Number(draft.grandTotal)+Number(freightAmount)).toFixed(2)} {draft.currency === 'USD' ? 'USD' : 'Bs'}</p>
                <p>El flete aumenta el costo del inventario y se registra como deuda aparte con el transportista; no se cuenta como gasto operativo ni modifica el importe fiscal de la factura.</p>
              </div>}
            </section>}
            {draft.warnings.length > 0 && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3"><p className="text-xs font-bold text-amber-900 flex items-center gap-2"><AlertCircle className="w-4 h-4" /> Datos que requieren revisión</p><ul className="mt-2 list-disc pl-5 text-xs text-amber-800 space-y-1">{draft.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
          </>}

          {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 flex gap-2"><AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />{error}</div>}
          {success && <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 flex gap-2"><CheckCircle2 className="w-4 h-4" />{success}</div>}
        </div>

        <footer className="sticky bottom-0 bg-white border-t border-slate-200 p-4 sm:px-6 flex items-center justify-between gap-3">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-600 hover:bg-slate-50">Cancelar</button>
          {draft && <button type="button" onClick={() => void confirm()} disabled={saving || loading} className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold disabled:opacity-50">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            {saving ? 'Registrando compra…' : 'Confirmar compra e ingresar inventario'}
          </button>}
        </footer>
      </section>
      {shareValue && <InvoiceImageShareDialog value={shareValue} onClose={() => setShareValue(null)} />}
    </div>
  );
}


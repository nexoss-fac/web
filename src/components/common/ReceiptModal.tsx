import { SalePrintSheet,printSaleSheet } from './SalePrintSheet';
import { invoicePaper,type InvoicePrintSettings,type PaperKey } from '../../domain/invoicePrintLayout';
import { salePaymentLabel } from '../../domain/saleBankTransfer';
import React, { useEffect, useRef, useState } from 'react';
import {
  Printer,
  CheckCircle,
  X,
  Share2,
  Calendar,
  Edit2,
  Check,
  Copy,
  Receipt,
  Smartphone,
  Sliders,
  DollarSign,
  ShieldCheck,
  Clock,
  Sparkles,
  Mail,
  Loader2
} from 'lucide-react';
import { Sale } from '../../types';
import { useStore } from '../../context/StoreContext';
import { BarcodeSvg } from './BarcodeSvg';
import { resolveIndustryTemplate, COMPANY_INDUSTRIES } from '../../domain/companyIndustries';
import { MakdLogo } from './MakdLogo';
import { MacizoPreprintedInvoice } from './MacizoPreprintedInvoice';
import { InvoiceImageShareDialog, type InvoiceImageShare } from './InvoiceImageShareDialog';
import { renderSaleInvoiceImages } from '../../utils/saleInvoiceImage';
import { renderThermalTicketImage } from '../../utils/thermalTicketImage';

interface ReceiptModalProps {
  sale: Sale | null;
  onClose: () => void;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({ sale, onClose }) => {
  const industry = COMPANY_INDUSTRIES[resolveIndustryTemplate(localStorage.getItem('nexoss_active_company_industry'))];
  const activeCompanyName = localStorage.getItem('nexoss_active_company_name') || '';
  const companyRif = localStorage.getItem('nexoss_active_company_rif') || '';
  const companyPhone = localStorage.getItem('nexoss_active_company_phone') || '';
  const companyEmail = localStorage.getItem('nexoss_active_company_email') || '';
  const companyAddress = localStorage.getItem('nexoss_active_company_address') || '';
  const companyLogo = localStorage.getItem('nexoss_active_company_logo') || '';
  const isMacizoNatural = /macizo\s*natural|fitgurt/i.test(activeCompanyName);
  const isFootwear = resolveIndustryTemplate(localStorage.getItem('nexoss_active_company_industry')) === 'footwear';
  const { updateSaleDate, activeCompanyId } = useStore();
  const [companyAtOpen] = useState(activeCompanyId);
  const sharingAllowed = Boolean(activeCompanyId && companyAtOpen === activeCompanyId);
  const [invoiceShare, setInvoiceShare] = useState<(InvoiceImageShare & {saleId: string}) | null>(null);
  const shareGeneration = useRef(0);
  const thermalTicket = useRef<HTMLDivElement>(null);
  const [sharePreparing, setSharePreparing] = useState(false);
  const [shareError, setShareError] = useState('');
  const [viewOverride,setActiveView]=useState<'thermal'|'digital'|'macizo'|PaperKey|null>(null);
  const [printSettings,setPrintSettings]=useState<InvoicePrintSettings|null>(null);
  const [printError,setPrintError]=useState('');
  const sheet=useRef<HTMLDivElement>(null);
  const verifiedPrint=sharingAllowed&&printSettings?.companyId===activeCompanyId?printSettings:null;
  const preferred=verifiedPrint?.layout.selected;
  const activeView=viewOverride??(preferred&&preferred!=='current'?preferred:'thermal');
  const selectedPaper=activeView==='letter'||activeView==='halfLetter'?activeView:null;
  useEffect(()=>{
    if(!sharingAllowed||!sale?.id)return;
    let ctl=new AbortController();
    const load=()=>{
     ctl.abort();ctl=new AbortController();const {signal}=ctl;
     void fetch('/api/company/invoice-layout',{headers:{'X-Company-Id':activeCompanyId},cache:'no-store',signal})
       .then(r=>r.ok?r.json():null).then(data=>{if(!signal.aborted&&data?.companyId===activeCompanyId)setPrintSettings(data);}).catch(()=>{});
    };
    load();
    window.addEventListener('nexoss:invoice-layout-updated',load);
    return()=>{ctl.abort();window.removeEventListener('nexoss:invoice-layout-updated',load);};
  },[activeCompanyId,sharingAllowed,sale?.id]);
  const [thermalWidth, setThermalWidth] = useState<'80mm' | '58mm'>('80mm');
  const [isEditingDate, setIsEditingDate] = useState(false);
  const [editDateValue, setEditDateValue] = useState(sale?.fecha ? sale.fecha.slice(0, 16) : '');
  const [copiedText, setCopiedText] = useState(false);
  const [emailRecipient, setEmailRecipient] = useState(sale?.cliente_correo || '');
  const [emailSending, setEmailSending] = useState(false);
  const [emailStatus, setEmailStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    setEmailRecipient(sale?.cliente_correo || '');
    setEmailStatus(null);
  }, [sale?.id, sale?.cliente_correo]);

  useEffect(() => {
    setInvoiceShare(null);
    setShareError('');
    setSharePreparing(false);
    return () => { shareGeneration.current++; };
  }, [sale?.id, activeCompanyId]);

  if (!sale) return null;

  const handleSaveDate = () => {
    if (!editDateValue) return;
    const isoDate = new Date(editDateValue).toISOString();
    updateSaleDate(sale.id, isoDate);
    sale.fecha = isoDate;
    setIsEditingDate(false);
  };

  const handlePrint = () => {
    if(selectedPaper){
     if(!verifiedPrint||!sheet.current?.querySelector('[data-sale-print-sheet]')){setPrintError('No se pudo verificar la empresa de este comprobante.');return;}
     setPrintError('');
     if(!printSaleSheet(sheet.current.querySelector('[data-sale-print-sheet]') as HTMLElement,verifiedPrint,selectedPaper))setPrintError('Permite ventanas emergentes para ver e imprimir la plantilla.');
     return;
    }
    if (activeView !== 'macizo') {
      window.print();
      return;
    }

    // La factura preimpresa de Macizo se imprime en un documento aislado.
    // Así evitamos que los estilos de visibilidad del modal oculten el contenido
    // cuando el navegador genera la vista previa.
    const invoice = document.getElementById('macizo-preprinted-invoice');
    if (!invoice) {
      window.print();
      return;
    }

    const printWindow = window.open('', '_blank', 'width=850,height=1100');
    if (!printWindow) {
      window.alert('El navegador bloqueó la ventana de impresión. Permite las ventanas emergentes para NEXOSS e inténtalo de nuevo.');
      return;
    }

    // Documento de impresión aislado. Conserva tipografía y estilos visuales de la app,
    // pero define explícitamente la geometría física y el ancho de cada sección.
    const stylesheets = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
      .map((link) => `<link rel="stylesheet" href="${link.href}">`)
      .join('');
    const invoiceMarkup = invoice.outerHTML;

    printWindow.document.open();
    printWindow.document.write(`<!doctype html>
      <html lang="es">
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <title>Factura Macizo</title>
          ${stylesheets}
          <style>
            @page { size: letter portrait; margin: 0; }
            html, body { width: 8.5in; height: 11in; margin: 0; padding: 0; overflow: hidden; background: transparent; }
            body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            #macizo-preprinted-invoice {
              display: block; position: relative; box-sizing: border-box;
              width: 8.268in; height: 5.846in; max-width: none; aspect-ratio: auto; position: absolute; left: 0.116in; top: 0;
              margin: 0; padding: 0; overflow: hidden; border: 0; box-shadow: none;
              background: transparent; color: #111;
            }
            * { box-sizing: border-box !important; }
            #macizo-preprinted-invoice .macizo-content {
              position: absolute !important; left: .25in !important; right: .25in !important;
              width: auto !important; min-width: 0 !important; max-width: none !important;
              top: 1.57in !important; height: 3.4in !important; bottom: auto !important;
              display: flex !important; flex-direction: column !important; align-items: stretch !important;
            }
            #macizo-preprinted-invoice .macizo-content, #macizo-preprinted-invoice .macizo-content * { font-size: 11pt !important; line-height: 1.15 !important; }
            #macizo-preprinted-invoice .macizo-content > div {
              display: block !important; width: 100% !important; min-width: 0 !important;
              max-width: none !important; flex-shrink: 0 !important; margin-left: 0 !important;
              margin-right: 0 !important;
            }
            #macizo-preprinted-invoice .macizo-content > div:nth-child(1) {
              display: grid !important; grid-template-columns: minmax(0,1fr) minmax(0,1fr) !important;
            }
            #macizo-preprinted-invoice .macizo-content > div:nth-child(2) {
              display: grid !important; grid-template-columns: minmax(0,1fr) auto !important;
              width: 100% !important;
            }
            #macizo-preprinted-invoice .macizo-content > div:nth-child(3),
            #macizo-preprinted-invoice .macizo-content > div:nth-child(4) > div {
              display: grid !important; width: 100% !important;
              grid-template-columns: .55fr 3.3fr 1.15fr .45fr 1.35fr !important;
            }
            #macizo-preprinted-invoice .macizo-content > div:nth-child(4) {
              width: 100% !important; flex: 1 1 auto !important; min-height: 0 !important;
              overflow: hidden !important;
            }
            #macizo-preprinted-invoice .macizo-content > div:nth-child(5) {
              display: grid !important; grid-template-columns: minmax(0,1fr) auto !important;
              width: 100% !important; align-items: end !important;
            }
            #macizo-preprinted-invoice .macizo-content > div:nth-child(5) > div:first-child { min-width: 0 !important; }
            #macizo-preprinted-invoice .macizo-content > div:nth-child(5) > div:last-child { min-width: 2.25in !important; }
            #macizo-preprinted-invoice .macizo-screen-hint { display: none; }
          </style>
        </head>
        <body>${invoiceMarkup}</body>
      </html>`);
    printWindow.document.close();

    // Espera a que el documento y sus hojas de estilo estén cargados antes de abrir
    // el diálogo. Si se imprime durante about:blank, Edge genera una página vacía.
    const startPrint = async () => {
      try {
        await Promise.all(Array.from(printWindow.document.images).map((image) =>
          image.decode ? image.decode().catch(() => undefined) : Promise.resolve()
        ));
        if (printWindow.document.fonts?.ready) {
          await printWindow.document.fonts.ready;
        }
      } catch {
        // La impresión puede continuar aunque una fuente o imagen opcional falle.
      }
      printWindow.focus();
      printWindow.print();
    };

    if (printWindow.document.readyState === 'complete') {
      void startPrint();
    } else {
      printWindow.addEventListener('load', () => { void startPrint(); }, { once: true });
    }
  };

  const getReceiptSummaryText = () => {
    return (
      `*NEXOSS - COMPROBANTE DE COMPRA*\n` +
      `Factura: #${sale.numero_factura}\n` +
      `Cliente: ${sale.cliente_nombre} ${sale.cliente_apellido || ''}\n` +
      (sale.cliente_rif ? `Cédula/RIF: ${sale.cliente_rif}\n` : '') +
      `Fecha: ${new Date(sale.fecha).toLocaleString('es-VE')}\n` +
      `Total USD: $${sale.total_usd.toFixed(2)}\n` +
      `Total Bs: ${sale.total_bs.toLocaleString('es-VE', { minimumFractionDigits: 2 })} Bs (Tasa: ${sale.tasa_cambio.toFixed(2)})\n\n` +
      `*Productos comprados:*\n` +
      sale.items.map((it) => `• ${it.nombre_producto} (${industry.variantLabel} ${it.talla}) x${it.cantidad} = $${it.subtotal.toFixed(2)}`).join('\n') +
      `\n\n*Formas de Pago:*\n` +
      sale.pagos.map((p) => `• ${salePaymentLabel(p)}: ${p.moneda === 'Bs' ? `${p.monto.toFixed(2)} Bs` : `$${p.monto.toFixed(2)}`}`).join('\n') +
      `\n\n¡Gracias por preferir NEXOSS!\nSede no configurada, Sede no configurada, Ubicación no configurada.`
    );
  };

  const handleCopySummary = async () => {
    try {
      await navigator.clipboard.writeText(getReceiptSummaryText());
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 2500);
    } catch {
      // fallback
    }
  };

  const handleSendEmail = async () => {
    if (!sale || emailSending) return;
    const recipient = emailRecipient.trim();
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(recipient)) {
      setEmailStatus({ type: 'error', message: 'Introduce un correo válido para enviar la factura.' });
      return;
    }
    setEmailSending(true);
    setEmailStatus(null);
    try {
      const response = await fetch(`/api/sales/${encodeURIComponent(sale.id)}/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: recipient }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result?.sent !== true) throw new Error(result?.error || 'No se pudo enviar la factura.');
      setEmailStatus({ type: 'success', message: `Factura enviada al proveedor de correo para ${recipient}.` });
    } catch (error) {
      setEmailStatus({ type: 'error', message: error instanceof Error ? error.message : 'No se pudo enviar la factura.' });
    } finally {
      setEmailSending(false);
    }
  };

  const handleShareWhatsApp = async () => {
    if (!sharingAllowed || sharePreparing || (activeView === 'thermal' && isEditingDate)) return;
    const generation = ++shareGeneration.current;
    setSharePreparing(true);
    setShareError('');
    try {
      const wantsTicket = activeView === 'thermal';
      const paper = thermalTicket.current;
      if (wantsTicket && !paper) throw new Error('No se encontró el ticket para compartir.');
      const files = wantsTicket && paper ? await renderThermalTicketImage(paper, sale.numero_factura) : await renderSaleInvoiceImages(sale, {
        name: activeCompanyName, rif: companyRif, address: companyAddress, logo: companyLogo,
        variantLabel: isFootwear ? industry.variantLabel : undefined,
      });
      if (generation !== shareGeneration.current) return;
      setInvoiceShare({
        files, saleId: sale.id, filesOnly: wantsTicket,
        message: `Hola, te compartimos la imagen de la factura N.º ${sale.numero_factura} de ${activeCompanyName}.`,
      });
    } catch (error) {
      if (generation === shareGeneration.current) {
        setShareError(error instanceof Error ? error.message : 'No se pudo preparar la imagen.');
      }
    } finally {
      if (generation === shareGeneration.current) setSharePreparing(false);
    }
  };

  return (
    <div id="nexoss-receipt-modal" className="fixed inset-0 bg-slate-950/70 flex items-center justify-center p-2 sm:p-4 z-50 overflow-y-auto backdrop-blur-xs print:p-0 print:bg-white print:static">
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #nexoss-receipt-print-area, #nexoss-receipt-print-area * { visibility: visible !important; }
          #nexoss-receipt-print-area {
            position: fixed !important; left: 0 !important; top: 0 !important;
            width: 100% !important; margin: 0 !important; padding: 0 !important;
            overflow: visible !important; background: white !important;
          }
          #nexoss-receipt-modal .print-hide { display: none !important; }
          #nexoss-receipt-print-area .print-receipt-container {
            width: 80mm !important; max-width: 80mm !important;
            margin: 0 auto !important; box-shadow: none !important;
          }
        }
      `}</style>
      <div className={`bg-white border border-slate-200 rounded-2xl ${activeView === 'macizo' || selectedPaper ? 'max-w-6xl' : 'max-w-lg'} w-full shadow-2xl overflow-hidden print:border-none print:shadow-none print:bg-white print:text-black my-4 sm:my-8 flex flex-col`}>
        
        {/* Modal Top Header (Screen Only) */}
        <div className="p-3.5 sm:p-4 bg-slate-900 text-white flex items-center justify-between print-hide">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-white/10 flex items-center justify-center text-emerald-400 shrink-0">
              <CheckCircle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-xs sm:text-sm text-white truncate">
                Comprobante de Venta Emitido
              </h3>
              <p className="text-[11px] text-slate-400 font-mono truncate">
                Factura #{sale.numero_factura} • {new Date(sale.fecha).toLocaleDateString('es-VE')}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition cursor-pointer shrink-0"
            title="Cerrar modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* View Switcher: Ticket Térmico vs Comprobante Digital (Screen Only) */}
        <div className="bg-slate-100 p-2 border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap print-hide">
          <div className="flex items-center bg-white p-1 rounded-xl border border-slate-200 shadow-2xs">
            <button
              type="button"
              onClick={() => setActiveView('thermal')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                activeView === 'thermal'
                  ? 'bg-slate-900 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>Ticket Térmico POS</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveView('digital')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                activeView === 'digital'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>Voucher Digital</span>
            </button>
            {verifiedPrint&&(['letter','halfLetter'] as const).map(paper=><button key={paper} type="button"
              aria-pressed={activeView===paper} onClick={()=>setActiveView(paper)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold ${activeView===paper?'bg-slate-900 text-white':'text-slate-600 hover:bg-slate-100'}`}>
              {invoicePaper[paper].label}</button>)}
            {isMacizoNatural && (
              <button
                type="button"
                onClick={() => setActiveView('macizo')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                  activeView === 'macizo'
                    ? 'bg-emerald-700 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Receipt className="w-3.5 h-3.5" />
                <span>Factura preimpresa Macizo</span>
              </button>
            )}
          </div>

          {/* Width selector when in Thermal Mode */}
          {activeView === 'thermal' && (
            <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-600 bg-white px-2 py-1 rounded-xl border border-slate-200">
              <span className="text-slate-400 text-[10px] uppercase font-bold">Papel:</span>
              <button
                type="button"
                onClick={() => setThermalWidth('80mm')}
                className={`px-2 py-0.5 rounded text-[11px] font-bold transition cursor-pointer ${
                  thermalWidth === '80mm'
                    ? 'bg-indigo-50 text-indigo-700 border border-indigo-200 font-black'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                80mm
              </button>
              <button
                type="button"
                onClick={() => setThermalWidth('58mm')}
                className={`px-2 py-0.5 rounded text-[11px] font-bold transition cursor-pointer ${
                  thermalWidth === '58mm'
                    ? 'bg-indigo-50 text-indigo-700 border border-indigo-200 font-black'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                58mm
              </button>
            </div>
          )}
        </div>

        {/* Modal Scrollable Body */}
        <div id="nexoss-receipt-print-area" className="p-3 sm:p-5 bg-slate-100/60 overflow-y-auto min-h-0 max-h-[calc(85vh-180px)] flex items-start justify-center print:p-0 print:bg-white print:max-h-none">
          
          {/* ======================================================== */}
          {/* VIEW 1: TICKET TÉRMICO (Realista con corte dentado y POS) */}
          {/* ======================================================== */}
          {activeView === 'thermal' && (
            <div ref={thermalTicket}
              className={`w-full shrink-0 bg-stone-50 text-stone-900 font-mono text-[11px] leading-relaxed shadow-lg border border-stone-200/80 rounded-sm relative print-receipt-container transition-all mx-auto ${
                thermalWidth === '58mm' ? 'max-w-[280px] p-3 text-[10px]' : 'max-w-[340px] sm:max-w-[360px] p-4 sm:p-5'
              }`}
            >
              {/* Sawtooth Top Edge */}
              <div className="thermal-sawtooth-top -mt-4 sm:-mt-5 mb-3 print-hide opacity-80" />

              {/* Receipt Header */}
              <div className="text-center pb-3 border-b border-dashed border-stone-400 space-y-0.5">
                {companyLogo && <img src={companyLogo} alt="Logo de la empresa" className="mx-auto mb-1 max-h-12 max-w-28 object-contain" />}
                <h2 className="text-base sm:text-lg font-black tracking-wider text-stone-950 uppercase">
                  {activeCompanyName || 'NEXOSS'}
                </h2>
                <p className="text-[10px] font-bold text-stone-600 uppercase tracking-widest">
                  {isMacizoNatural ? 'Más cerca de ti' : 'Comprobante de venta'}
                </p>
                {companyRif && <p className="text-[10px] text-stone-600 font-semibold">RIF: {companyRif}</p>}
                {companyAddress && <p className="text-[9.5px] text-stone-500 leading-tight px-2">{companyAddress}</p>}
                {(companyPhone || companyEmail) && <p className="text-[9.5px] text-stone-500">{[companyPhone, companyEmail].filter(Boolean).join(' • ')}</p>}

                {/* Invoice Tag */}
                <div className="mt-2.5 inline-block px-3 py-1 bg-stone-200/90 text-stone-900 border border-stone-300 rounded font-black text-xs tracking-wider">
                  FACTURA #{sale.numero_factura}
                </div>
                {sale.estado === 'anulada' && <p className="font-bold text-rose-800">FACTURA ANULADA</p>}

                {/* Date with quick editor */}
                <div className="mt-1.5 flex items-center justify-center gap-1.5 text-[10px] text-stone-600">
                  {isEditingDate ? (
                    <div className="flex items-center gap-1 bg-stone-200 p-1 rounded print-hide">
                      <input
                        type="datetime-local"
                        value={editDateValue}
                        onChange={(e) => setEditDateValue(e.target.value)}
                        className="px-1.5 py-0.5 text-[10px] border border-stone-400 rounded bg-white text-stone-900"
                      />
                      <button
                        type="button"
                        onClick={handleSaveDate}
                        className="p-1 bg-emerald-600 text-white rounded hover:bg-emerald-700 cursor-pointer"
                        title="Guardar nueva fecha"
                      >
                        <Check className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsEditingDate(false)}
                        className="p-1 text-stone-600 hover:text-stone-900 cursor-pointer"
                        title="Cancelar"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1">
                      <span>{new Date(sale.fecha).toLocaleString('es-VE')}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditDateValue(sale.fecha ? sale.fecha.slice(0, 16) : '');
                          setIsEditingDate(true);
                        }}
                        className="p-0.5 text-stone-500 hover:text-stone-900 rounded print-hide cursor-pointer"
                        title="Modificar fecha de emisión"
                      >
                        <Edit2 className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Customer Info */}
              <div className="py-2.5 border-b border-dashed border-stone-400 space-y-1 text-[10.5px]">
                <div className="flex justify-between items-baseline gap-2">
                  <span className="text-stone-500 shrink-0">CLIENTE:</span>
                  <span className="font-bold text-stone-900 truncate text-right">
                    {sale.cliente_nombre} {sale.cliente_apellido || ''}
                  </span>
                </div>
                {sale.cliente_rif && (
                  <div className="flex justify-between items-baseline gap-2">
                    <span className="text-stone-500 shrink-0">CÉDULA / RIF:</span>
                    <span className="font-bold text-stone-900">{sale.cliente_rif}</span>
                  </div>
                )}
                {sale.cliente_telefono && (
                  <div className="flex justify-between items-baseline gap-2">
                    <span className="text-stone-500 shrink-0">TELÉFONO:</span>
                    <span className="text-stone-900">{sale.cliente_telefono}</span>
                  </div>
                )}
                <div className="flex justify-between items-start gap-2">
                  <span className="text-stone-500 shrink-0">DIRECCIÓN:</span>
                  <span className="text-stone-900 text-right break-words">{sale.cliente_direccion || 'No indicada'}</span>
                </div>
                <div data-ticket-internal className="flex justify-between items-baseline gap-2">
                  <span className="text-stone-500 shrink-0">CAJERO / TURNO:</span>
                  <span className="text-stone-900 font-semibold">{sale.usuario || 'Cajero Principal'}</span>
                </div>
              </div>

              {/* Items Table */}
              <div className="py-2.5 border-b border-dashed border-stone-400">
                <div className="flex justify-between text-[10px] font-black uppercase text-stone-500 pb-1 border-b border-stone-300">
                  <span>CANT / DESCRIPCIÓN</span>
                  <span>TOTAL ($)</span>
                </div>

                <div className="divide-y divide-stone-200/70 pt-1 space-y-1.5">
                  {sale.items.map((item, idx) => (
                    <div key={idx} className="pt-1.5 first:pt-0">
                      <div className="flex justify-between items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-stone-950 break-words leading-tight">
                            {item.cantidad}x {item.nombre_producto}
                          </p>
                          <p className="text-[10px] text-stone-600 mt-0.5">
                            {industry.variantLabel}: <strong>{item.talla}</strong> • P.U: ${item.precio_unitario.toFixed(2)}
                          </p>
                        </div>
                        <div className="font-black text-stone-950 font-mono shrink-0 text-right">
                          ${item.subtotal.toFixed(2)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Totals & Tax */}
              <div className="py-2.5 border-b border-dashed border-stone-400 space-y-1.5 text-right">
                <div className="flex justify-between text-stone-600">
                  <span>SUBTOTAL:</span>
                  <span className="font-bold text-stone-900">${sale.subtotal_usd.toFixed(2)}</span>
                </div>

                {sale.descuento_usd > 0 && (
                  <div className="flex justify-between text-emerald-800 font-bold">
                    <span>DESCUENTO APLICADO:</span>
                    <span>-${sale.descuento_usd.toFixed(2)}</span>
                  </div>
                )}

                {sale.aplica_iva && (
                  <div className="flex justify-between text-stone-600">
                    <span>IVA 16% {sale.iva_incluido ? '(incluido)' : ''}:</span>
                    <span className="font-bold text-stone-900">${sale.iva_monto_usd.toFixed(2)}</span>
                  </div>
                )}

                <div className="pt-2 border-t border-stone-400 flex justify-between items-baseline">
                  <span className="font-black text-stone-950 text-xs sm:text-sm">TOTAL USD:</span>
                  <span className="font-black text-stone-950 text-base sm:text-lg">
                    ${sale.total_usd.toFixed(2)}
                  </span>
                </div>

                <div className="flex justify-between items-baseline pt-0.5 text-stone-700">
                  <span className="text-[10px]">TASA OFICIAL BCV:</span>
                  <span className="font-bold">{sale.tasa_cambio.toFixed(2)} Bs/$</span>
                </div>

                <div className="flex justify-between items-baseline pt-0.5 border-t border-stone-300 font-bold text-stone-900">
                  <span className="text-xs">TOTAL EN BS:</span>
                  <span className="text-sm sm:text-base font-black">
                    {sale.total_bs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Bs
                  </span>
                </div>
              </div>

              {/* Payments Breakdown */}
              <div className="py-2.5 border-b border-dashed border-stone-400 space-y-1 text-[10.5px]">
                <div className="font-black text-stone-500 uppercase text-[9.5px] pb-1">
                  MÉTODOS DE PAGO RECIBIDOS
                </div>
                {sale.pagos.map((p, idx) => {
                  const isCashea = (p.cuenta || '').toLowerCase().includes('cashea');
                  return (
                    <div key={idx} className="flex justify-between items-baseline">
                      <div className="min-w-0 pr-2">
                        <span className="font-bold text-stone-900">{salePaymentLabel(p)}</span>
                        {p.referencia_pos && <span className="ml-1">(Voucher: {p.referencia_pos})</span>}
                        {p.referencia && (
                          <span data-ticket-internal className="text-stone-500 text-[9.5px] ml-1">
                            (Ref: {p.referencia})
                          </span>
                        )}
                        {isCashea && (
                          <span data-ticket-internal className="ml-1 text-[9px] font-black uppercase text-amber-800">
                            [{p.estado_liquidacion === 'conciliado_en_banco' ? 'Liquidado' : 'Por Conciliar'}]
                          </span>
                        )}
                      </div>
                      <span className="font-bold text-stone-950 shrink-0">
                        {p.moneda === 'Bs' ? `${p.monto.toFixed(2)} Bs` : `$${p.monto.toFixed(2)}`}
                      </span>
                    </div>
                  );
                })}

                {/* Cashea summary if exists */}
                {sale.total_cashea_pendiente_usd !== undefined && sale.total_cashea_pendiente_usd > 0 && (
                  <div data-ticket-internal className="mt-2 pt-1.5 border-t border-stone-300 text-[10px] text-stone-700">
                    <div className="flex justify-between">
                      <span>Caja Inmediata:</span>
                      <span className="font-bold">${(sale.total_positivo_inmediato_usd || 0).toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-amber-900 font-bold">
                      <span>Saldo Cashea:</span>
                      <span>${sale.total_cashea_pendiente_usd.toFixed(2)}</span>
                    </div>
                  </div>
                )}
                {!!sale.cashea_abonos?.length && (
                  <div data-ticket-internal className="mt-2 pt-1.5 border-t border-stone-300 text-[9px] text-stone-700">
                    <p className="font-black uppercase tracking-wide mb-1">Abonos Cashea registrados</p>
                    {sale.cashea_abonos.map((abono) => (
                      <div key={abono.id} className="flex justify-between gap-2 py-0.5">
                        <span className="min-w-0 truncate">{abono.fecha?.slice(0, 10)} · Cuota {abono.cuota || 'N/D'} · Ref. {abono.referencia || 'N/D'}</span>
                        <span className="font-bold shrink-0">-${Number(abono.monto_aplicado_usd || 0).toFixed(2)}</span>
                      </div>
                    ))}
                    <div className="flex justify-between border-t border-stone-200 mt-1 pt-1 font-black text-amber-900">
                      <span>Saldo pendiente actual</span>
                      <span>${Number(sale.total_cashea_pendiente_usd || 0).toFixed(2)}</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Barcode & Footer Notice */}
              <div className="pt-3 text-center space-y-2">
                <div className="flex flex-col items-center justify-center">
                  <BarcodeSvg
                    value={sale.numero_factura || 'NEXOSS-DEMO'}
                    height={38}
                    className="max-w-[200px]"
                  />
                  <p className="text-[9px] font-mono text-stone-500 tracking-widest mt-1">
                    *{sale.numero_factura}*
                  </p>
                </div>

                <div className="text-[9.5px] text-stone-600 leading-tight space-y-0.5">
                  <p className="font-bold text-stone-900">¡GRACIAS POR SU PREFERENCIA!</p>
                  <p>Cambios de talla únicamente dentro de los 7 días continuos presentando este comprobante.</p>
                  <p className="text-stone-500 italic">{isFootwear ? "El calzado debe estar sin uso y en su caja original." : "Conserva este comprobante para cualquier consulta."}</p>
                </div>
              </div>

              {/* Sawtooth Bottom Edge */}
              <div className="thermal-sawtooth-bottom -mb-4 sm:-mb-5 mt-4 print-hide opacity-80" />
            </div>
          )}

          {selectedPaper&&verifiedPrint&&<div ref={sheet} className="w-full rounded-lg border bg-white p-4">{verifiedPrint.layout.margins[selectedPaper].hideCompanyHeader&&<p className="print-hide mb-3 text-xs text-slate-600">Forma libre preimpresa. Imprime al 100 % sin «Encabezados y pies de página» del navegador.</p>}<SalePrintSheet sale={sale} settings={verifiedPrint} paper={selectedPaper}/></div>}
          {activeView === 'macizo' && isMacizoNatural && (
            <div className="w-full flex justify-center">
              <MacizoPreprintedInvoice sale={sale} />
            </div>
          )}

          {/* ======================================================== */}
          {/* VIEW 2: VOUCHER DIGITAL MÓVIL (Elegante para WhatsApp) */}
          {/* ======================================================== */}
          {activeView === 'digital' && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-md max-w-md w-full overflow-hidden">
              
              {/* Voucher Brand Banner */}
              <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 p-5 text-white relative overflow-hidden">
                <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-500/10 rounded-full blur-2xl pointer-events-none" />
                
                <div className="flex items-center justify-between relative z-10">
                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 bg-white rounded-xl flex items-center justify-center p-1.5 shadow-md">
                      <MakdLogo size={42} showSlogan={false} />
                    </div>
                    <div>
                      <h2 className="text-base font-black tracking-tight uppercase">NEXOSS</h2>
                      <p className="text-[10px] text-indigo-200">Comprobante Digital Oficial</p>
                    </div>
                  </div>

                  <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold">
                    PAGADO
                  </span>
                </div>

                <div className="mt-4 pt-3 border-t border-white/10 flex items-center justify-between text-xs font-mono">
                  <span className="text-slate-300">Factura: #{sale.numero_factura}</span>
                  <span className="text-indigo-200">{new Date(sale.fecha).toLocaleDateString('es-VE')}</span>
                </div>
              </div>

              {/* Voucher Body */}
              <div className="p-4 sm:p-5 space-y-4">
                
                {/* Customer card */}
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-medium">Cliente:</span>
                    <span className="font-bold text-slate-900">{sale.cliente_nombre} {sale.cliente_apellido || ''}</span>
                  </div>
                  {sale.cliente_rif && (
                    <div className="flex justify-between">
                      <span className="text-slate-500 font-medium">Cédula / RIF:</span>
                      <span className="font-mono text-slate-800">{sale.cliente_rif}</span>
                    </div>
                  )}
                  {sale.cliente_telefono && (
                    <div className="flex justify-between">
                      <span className="text-slate-500 font-medium">Teléfono:</span>
                      <span className="text-slate-800">{sale.cliente_telefono}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-start gap-3">
                    <span className="text-slate-500 font-medium shrink-0">Dirección:</span>
                    <span className="text-slate-800 text-right break-words">{sale.cliente_direccion || 'No indicada'}</span>
                  </div>
                </div>

                {/* Items */}
                <div className="space-y-2">
                  <span className="text-xs font-black uppercase text-slate-500 tracking-wider block">
                    Productos adquiridos ({sale.items.reduce((acc, it) => acc + it.cantidad, 0)} {industry.unitLabel})
                  </span>

                  <div className="space-y-2">
                    {sale.items.map((it, idx) => (
                      <div key={idx} className="p-3 bg-slate-50 hover:bg-slate-100/70 rounded-xl border border-slate-200 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 text-xs sm:text-sm truncate">
                            {it.nombre_producto}
                          </p>
                          <div className="flex items-center gap-2 mt-1">
                            <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-bold">
                              {industry.variantLabel} {it.talla}
                            </span>
                            <span className="text-xs text-slate-500 font-mono">
                              {it.cantidad} {industry.unitLabel} x ${it.precio_unitario.toFixed(2)}
                            </span>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="text-sm font-black font-mono text-slate-900">
                            ${it.subtotal.toFixed(2)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Totals Highlight Box */}
                <div className="bg-gradient-to-br from-indigo-50 to-indigo-100/60 p-4 rounded-2xl border border-indigo-200 space-y-2">
                  <div className="flex justify-between text-xs text-slate-600 font-semibold">
                    <span>Subtotal:</span>
                    <span className="font-mono text-slate-900">${sale.subtotal_usd.toFixed(2)}</span>
                  </div>
                  {sale.descuento_usd > 0 && (
                    <div className="flex justify-between text-xs text-emerald-700 font-bold">
                      <span>Descuento aplicado:</span>
                      <span className="font-mono">-${sale.descuento_usd.toFixed(2)}</span>
                    </div>
                  )}
                  {sale.aplica_iva && (
                    <div className="flex justify-between text-xs text-slate-600 font-semibold">
                      <span>IVA (16% SENIAT) {sale.iva_incluido ? 'incluido' : 'adicional'}:</span>
                      <span className="font-mono text-slate-900">${sale.iva_monto_usd.toFixed(2)}</span>
                    </div>
                  )}

                  <div className="pt-2 border-t border-indigo-200 flex items-baseline justify-between">
                    <span className="font-black text-slate-900 text-sm">TOTAL USD:</span>
                    <span className="text-2xl font-black font-mono text-indigo-700">
                      ${sale.total_usd.toFixed(2)}
                    </span>
                  </div>

                  <div className="flex items-baseline justify-between text-xs font-bold text-slate-700 pt-0.5">
                    <span>Total en Bolívares (Tasa {sale.tasa_cambio.toFixed(2)}):</span>
                    <span className="text-base font-black font-mono text-slate-900">
                      {sale.total_bs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Bs
                    </span>
                  </div>
                </div>

                {/* Payments Badge List */}
                <div className="space-y-1.5">
                  <span className="text-xs font-black uppercase text-slate-500 tracking-wider block">
                    Forma de Pago
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {sale.pagos.map((p, idx) => (
                      <span
                        key={idx}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 text-xs font-bold border border-slate-200 flex items-center gap-1.5"
                      >
                        <span>{salePaymentLabel(p)}</span>
                        <span className="font-mono text-indigo-700">
                          ({p.moneda === 'Bs' ? `${p.monto.toFixed(2)} Bs` : `$${p.monto.toFixed(2)}`})
                        </span>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Guarantee & Store Details */}
                <div className="p-3 bg-slate-50 rounded-xl text-center text-xs text-slate-600 space-y-1">
                  <p className="font-bold text-slate-800">
                    Garantía de Cambio: 7 días continuos
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Ubicación no configurada • CC Sede no configurada, Sede no configurada PB
                  </p>
                </div>

              </div>
            </div>
          )}

        </div>

        {/* Modal Action Buttons Footer (Screen Only) */}
        <div className="p-3.5 sm:p-4 bg-white border-t border-slate-200 flex flex-wrap gap-2 print-hide">
          <div className="w-full flex flex-col sm:flex-row gap-2">
            <input type="email" value={emailRecipient} onChange={(event) => setEmailRecipient(event.target.value)} placeholder="Correo del cliente" aria-label="Correo del destinatario de la factura" className="flex-1 min-w-0 px-3 py-2.5 border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20" />
            <button type="button" onClick={handleSendEmail} disabled={emailSending} className="sm:min-w-[190px] px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer disabled:cursor-wait">
              {emailSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
              {emailSending ? 'Enviando…' : 'Enviar factura por correo'}
            </button>
          </div>
          {printError&&<p role="alert" className="w-full text-xs font-semibold text-rose-600">{printError}</p>}
          {sharingAllowed && shareError && <p role="alert" className="w-full text-xs font-semibold text-rose-600">{shareError}</p>}
          {emailStatus && <p role="status" aria-live="polite" className={`w-full text-xs font-semibold ${emailStatus.type === 'success' ? 'text-emerald-700' : 'text-rose-600'}`}>{emailStatus.message}</p>}
          <button
            type="button"
            onClick={handlePrint}
            className="flex-1 min-w-[120px] py-2.5 sm:py-3 px-3 sm:px-4 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer transition shadow-xs whitespace-nowrap shrink-0"
          >
            <Printer className="w-4 h-4 shrink-0" />
            <span>{selectedPaper ? 'Imprimir plantilla' : activeView === 'macizo' ? 'Imprimir factura Macizo' : 'Imprimir Ticket'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleShareWhatsApp()}
            disabled={!sharingAllowed || sharePreparing || (activeView === 'thermal' && isEditingDate)}
            className="flex-1 min-w-[130px] py-2.5 sm:py-3 px-3 sm:px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer transition shadow-md shadow-emerald-600/20 text-center"
          >
            <Share2 className="w-4 h-4 shrink-0" />
            <span>{sharePreparing ? 'Preparando imagen…' : 'Compartir imagen por WhatsApp'}</span>
          </button>

          <button
            type="button"
            onClick={handleCopySummary}
            className={`py-2.5 sm:py-3 px-3 sm:px-4 rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition cursor-pointer border whitespace-nowrap shrink-0 ${
              copiedText
                ? 'bg-emerald-50 text-emerald-700 border-emerald-300 font-black'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'
            }`}
            title="Copiar texto resumen de factura"
          >
            {copiedText ? (
              <>
                <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>¡Copiado!</span>
              </>
            ) : (
              <>
                <Copy className="w-4 h-4 text-slate-500 shrink-0" />
                <span className="hidden xs:inline">Copiar</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="py-2.5 sm:py-3 px-3 sm:px-4 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 rounded-xl font-bold text-xs sm:text-sm cursor-pointer transition whitespace-nowrap shrink-0"
          >
            Cerrar
          </button>
        </div>

      </div>
      {sharingAllowed && invoiceShare?.saleId === sale.id && (
        <InvoiceImageShareDialog value={invoiceShare} onClose={() => setInvoiceShare(null)} />
      )}
    </div>
  );
};


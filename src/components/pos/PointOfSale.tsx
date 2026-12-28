import { useCompanyPaymentProcesses } from '../../hooks/useCompanyPaymentProcesses';
import { isCasheaAccount } from '../../domain/companyPaymentProcesses';
import {heldPosKey, readHeldPosDrafts, saveHeldPosDrafts, restoreHeldPosLines, holdBlocked, type HeldPosDraft} from '../../domain/heldPosDraft';
import { FITGURT_DELIVERY_COMPANY_ID } from '../../domain/commercialDeliveryDate';
import { BANK_TRANSFER, buildSaleTransfer, emptySaleTransfer, salePaymentLabel, validateSaleTransfers } from '../../domain/saleBankTransfer';
import { isPointOfSaleAccount, normalizePointOfSaleReference, validatePointOfSaleReferences } from '../../domain/pointOfSaleReference';
import { expenseTransferBankOptions } from '../../domain/expenseTransfer';
import { SaleBankTransferFields } from './SaleBankTransferFields';
import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Search,
  ShoppingCart,
  Plus,
  Minus,
  Trash2,
  Check,
  AlertCircle,
  CreditCard,
  Banknote,
  Smartphone,
  Coins,
  Percent,
  User,
  Phone,
  FileText,
  DollarSign,
  Layers,
  Sparkles,
  RotateCcw,
  Landmark,
  ShieldCheck,
  Edit3,
  Tag,
  Calendar,
  BookmarkCheck,
  Maximize2,
  Minimize2,
  Columns,
  Receipt,
  LayoutGrid,
  List,
  Images,
  ShoppingBag,
  SlidersHorizontal,
  Clock,
  ArrowRight,
  ArrowLeft
} from 'lucide-react';
import { BarcodeCameraButton } from '../common/BarcodeCameraButton';
import { findProductsByBarcode } from '../../domain/barcodeCamera';
import confetti from 'canvas-confetti';
import { useStore } from '../../context/StoreContext';
import { VatAgentPreference } from './VatAgentPreference';
import { POINT_OF_SALE_CATALOG_VIEWS, readPointOfSaleCatalogView, writePointOfSaleCatalogView } from './pointOfSaleCatalogView';
import type { PointOfSaleCatalogView } from './pointOfSaleCatalogView';
import { ShoeProduct, SaleItem, SalePayment, Sale, ProductCategory, BdvVerificationResponse } from '../../types';
import { ReceiptModal } from '../common/ReceiptModal';
import { BdvVerificationModal } from '../common/BdvVerificationModal';
import { getTodayVenezuela, createSaleTimestamp } from '../../utils/dateUtils';
import { COMPANY_INDUSTRIES, resolveIndustryTemplate } from '../../domain/companyIndustries';

import { calculateCasheaSplit } from '../../domain/casheaSplit';
import { availableScannedFootwearSizes, catalogVariantLabel, descendingFootwearTags, groupFootwearModels, isFootwearCatalogProduct, orderFootwearCatalog } from '../../domain/footwearDisplayOrder';

type CheckoutPayment = SalePayment & { bdvApprovalCode?: string };
const isBdvMobileAccount = (name: string) => {
  const label = name.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
  return label.startsWith('pago movil') && /\b(?:bdv|banco de venezuela|0102)\b/.test(label);
};
const cents = (amount: number) => Math.round(amount * 100);

const catalogViewChoice = {
  lista: { label: 'Lista', icon: List },
  tarjetas: { label: 'Tarjetas', icon: LayoutGrid },
  galeria: { label: 'Galería', icon: Images },
} as const;

const CatalogPhoto = ({ src, alt, footwear, compact, companyId, deferredId }: {
  src?: string; alt: string; footwear: boolean; compact: boolean; companyId: string; deferredId?: string;
}) => {
  const frame = useRef<HTMLSpanElement>(null);
  const [unavailableSrc, setUnavailableSrc] = useState<string>();
  const [photo, setPhoto] = useState<{ key: string; url: string }>();
  const key = deferredId ? companyId + ':' + deferredId : '';
  useEffect(() => {
    if (src || !deferredId || !companyId || !frame.current) return;
    const controller = new AbortController();
    const node = frame.current;
    let url: string | undefined;
    const fetchPhoto = () => {
      void fetch('/api/pos/catalog/' + encodeURIComponent(deferredId) + '/photo', {
        signal: controller.signal,
        headers: { 'X-Company-Id': companyId },
      }).then(response => response.ok ? response.blob() : null).then(blob => {
        if (!blob || controller.signal.aborted || !blob.type.startsWith('image/')) return;
        url = URL.createObjectURL(blob);
        setPhoto({ key, url });
      }).catch(() => {});
    };
    const observer = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer?.disconnect();
      fetchPhoto();
    }, { rootMargin: '160px' }) : null;
    if (observer) observer.observe(node);
    else fetchPhoto();
    return () => {
      observer?.disconnect();
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [src, deferredId, companyId, key]);
  const resolved = src || (key && photo?.key === key ? photo.url : undefined);
  return <span ref={frame} className="flex h-full w-full items-center justify-center">
    {resolved && resolved !== unavailableSrc
      ? <img src={resolved} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer"
          className="h-full w-full object-contain" onError={() => setUnavailableSrc(resolved)} />
      : <span aria-label="Sin foto" role="img" className={compact ? 'text-xl' : 'text-3xl'}>{footwear ? '👟' : '📦'}</span>}
  </span>;
};

const normalizedType = (value: string) => value.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const matchesType = (type: string, selected: string) => selected === 'Todos' || normalizedType(type || '') === normalizedType(selected);

const VoucherReferenceInput = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <label className="grid min-w-0 gap-1 text-xs font-bold sm:col-span-2">
    Referencia del voucher *
    <input type="text" value={value} onChange={event => onChange(event.target.value)}
      maxLength={40} autoComplete="off" spellCheck={false} required
      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
      placeholder="Referencia de la operación" />
    <span className="font-normal text-slate-600">Copia la referencia del voucher individual, no el lote ni el número de tarjeta.</span>
  </label>
);

export interface CartItem {
  product: ShoeProduct;
  quantity: number;
  customPrice?: number; // Precio de venta modificado en facturación
  customCost?: number;  // Costo de producto modificado en facturación
}

export const PointOfSale: React.FC<{
  onNavigateToLayaways?: () => void;
  industryTemplate?: string;
  isMakdCompany?: boolean;
}> = ({ onNavigateToLayaways, industryTemplate = 'other', isMakdCompany = false }) => {
  const {
    activeCompanyId,
    currentUser,
    products: fullProducts,
    posCatalogProducts,
    catalogStatus,
    posCheckoutReady,
    forceSync,
    sales,
    exchangeRate,
    accounts,
    bankMovements,
    recordSale,
    userRole,
    getExchangeRateForDate,
    setExchangeRateForDate,
  } = useStore();
  const products = posCatalogProducts ?? fullProducts;
  const { view: paymentProcessView, error: paymentProcessError, retry: retryPaymentProcesses } = useCompanyPaymentProcesses(activeCompanyId || '');
  const casheaEnabled = paymentProcessView?.processes.cashea === true;
  const bdvVerificationEnabled = paymentProcessView?.processes.bdvVerification === true && paymentProcessView.bdvVerificationAvailable;
  const paymentAccounts = accounts.filter(account => casheaEnabled || !isCasheaAccount(account.nombre));

  const industryKey = resolveIndustryTemplate(industryTemplate);
  const industry = COMPANY_INDUSTRIES[industryKey];
  const isMacizoNatural = /macizo\s*natural/i.test(localStorage.getItem('nexoss_active_company_name') || '');
  const isFootwear = industryKey === 'footwear';
  const chooseSizeAfterScan = isFootwear && isMakdCompany;
  const posLayoutRef = useRef<HTMLDivElement>(null);

  // The app header is outside the scrolling main. Size the pinned invoice
  // against that actual scrollport so its last controls stay reachable.
  React.useLayoutEffect(() => {
    if (!isMakdCompany) return;
    const layout = posLayoutRef.current;
    const scrollport = layout?.closest('main');
    if (!layout || !scrollport) return;

    const syncHeight = () => {
      layout.style.setProperty('--pos-scrollport-height', `${scrollport.clientHeight}px`);
    };
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(scrollport);
    return () => observer.disconnect();
  }, [isMakdCompany]);

  // Search & Filter State
  const [catalogViews, setCatalogViews] = useState<ReadonlyMap<string, PointOfSaleCatalogView>>(() => new Map());
  const savedCatalogView = useMemo(() => readPointOfSaleCatalogView(activeCompanyId), [activeCompanyId]);
  const catalogView = catalogViews.get(activeCompanyId) ?? savedCatalogView;
  const isListView = catalogView === 'lista';
  const isGalleryView = catalogView === 'galeria';
  const selectCatalogView = (view: PointOfSaleCatalogView) => {
    setCatalogViews(current => new Map(current).set(activeCompanyId, view));
    writePointOfSaleCatalogView(activeCompanyId, view);
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [barcodeNotice, setBarcodeNotice] = useState('');
  const [scannedProductId, setScannedProductId] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('Todas');
  const [selectedBrand, setSelectedBrand] = useState('Todas');
  const [selectedType, setSelectedType] = useState('Todos');
  const [selectedSize, setSelectedSize] = useState('Todas');
  const [expandedFiltersFor, setExpandedFiltersFor] = useState<string | null>(null);
  const showMoreFilters = expandedFiltersFor === activeCompanyId;
  const extraFilterCount = Number(selectedBrand !== 'Todas') + Number(selectedType !== 'Todos');

  // Cart State
  const [cart, setCart] = useState<CartItem[]>([]);
  const [editingPricingId, setEditingPricingId] = useState<string | null>(null);
  const [discountType, setDiscountType] = useState<'none' | 'percent' | 'fixed'>('none');
  const [discountValue, setDiscountValue] = useState<number>(0);
  const [applyIva, setApplyIva] = useState(false);
  const [ivaIncluded, setIvaIncluded] = useState(true);
  const ivaPercent = 16;

  // Invoice & Customer Data
  const todayIso = getTodayVenezuela();
  const [invoiceDate, setInvoiceDate] = useState<string>(() => getTodayVenezuela());
  const invoicePrefix = isMacizoNatural ? 'MN' : 'MK';
  const [invoiceNumber, setInvoiceNumber] = useState<string>('');
  const [invoiceNumberError, setInvoiceNumberError] = useState('');
  const invoiceRequest = useRef(false);
  const [invoiceKeyReady, setInvoiceKeyReady] = useState(false);
  const [invoiceRecovery, setInvoiceRecovery] = useState<{ numero_factura: string; revision: string } | null>(null);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const finalizingRef = useRef(false);

  const [customSaleRate, setCustomSaleRate] = useState<string>('');
  const [isCustomSaleRate, setIsCustomSaleRate] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [customerLastName, setCustomerLastName] = useState('');
  const [customerRif, setCustomerRif] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [deliveryOrder, setDeliveryOrder] = useState('');
  const [paymentCondition, setPaymentCondition] = useState<'contado' | 'credito'>('contado');
  const [creditDays, setCreditDays] = useState<7 | 15>(15);
  const allowShortCredit = activeCompanyId === FITGURT_DELIVERY_COMPANY_ID;
  const [customerContactStatus, setCustomerContactStatus] = useState('');
  const [customerContacts, setCustomerContacts] = useState<Array<{ nombre: string; apellido?: string; documento?: string; telefono?: string; direccion?: string; correo?: string; trade_name?: string }>>([]);

  // Effective exchange rate for this sale (matches invoice date or custom rate)
  const effectiveExchangeRate = useMemo(() => {
    if (isCustomSaleRate && parseFloat(customSaleRate) > 0) {
      return parseFloat(customSaleRate);
    }
    // Si la fecha de la factura es hoy, usar directamente la tasa oficial BCV activa
    if (invoiceDate === todayIso && exchangeRate > 0) {
      return exchangeRate;
    }
    return getExchangeRateForDate(invoiceDate);
  }, [invoiceDate, todayIso, exchangeRate, isCustomSaleRate, customSaleRate, getExchangeRateForDate]);

  // Payment State (Mixed payments)
  const [isMixedPaymentOpen, setIsMixedPaymentOpen] = useState(false);
  const [singlePaymentAccount, setSinglePaymentAccount] = useState('Efectivo USD');
  const [singleVoucher, setSingleVoucher] = useState('');
  const [mixedVoucher, setMixedVoucher] = useState('');
  const [casheaVoucher, setCasheaVoucher] = useState('');
  const [mixedAccount, setMixedAccount] = useState('');
  const selectedMixedAccount = paymentAccounts.some(account => account.nombre === mixedAccount) ? mixedAccount : paymentAccounts[0]?.nombre || '';
  const [mixedTransferOpen, setMixedTransferOpen] = useState(false);
  const [transfer, setTransfer] = useState(emptySaleTransfer);
  const [transferAmount, setTransferAmount] = useState('');
  const transferBanks = useMemo(() => expenseTransferBankOptions(
    accounts, bankMovements.map(item => item.banco), transfer.currency),
    [accounts, bankMovements, transfer.currency]);
  const [mixedPayments, setMixedPayments] = useState<CheckoutPayment[]>([]);

  // Cashea Special Split State
  const [isCasheaSplitOpen, setIsCasheaSplitOpen] = useState(false);
  const [casheaInitialMode, setCasheaInitialMode] = useState<'percent' | 'usd'>('percent');
  const [casheaInitialUsd, setCasheaInitialUsd] = useState('');
  const [casheaDownPercent, setCasheaDownPercent] = useState<number>(40);
  const [casheaInstallments, setCasheaInstallments] = useState<3 | 6>(3);
  const [casheaDownAccount, setCasheaDownAccount] = useState<string>('Punto de Venta');

  // BDV Verification State
  const [showBdvModal, setShowBdvModal] = useState(false);
  const bdvAccounts = bdvVerificationEnabled ? accounts.filter(account => account.moneda === 'Bs' && isBdvMobileAccount(account.nombre)) : [];
  const pendingCasheaBdv = isMixedPaymentOpen ? mixedPayments.find(payment =>
    payment.id.startsWith('pay-inicial-') && bdvAccounts.some(account => account.nombre === payment.cuenta)
  ) : undefined;
  const bdvAccount = bdvAccounts.find(account =>
    account.nombre === (pendingCasheaBdv?.cuenta || (isMixedPaymentOpen ? selectedMixedAccount : singlePaymentAccount))
  ) || (isMixedPaymentOpen && bdvAccounts.length === 1 ? bdvAccounts[0] : undefined);
  const bdvVerifiedPayments = mixedPayments.filter(payment => payment.bdvApprovalCode);
  const bdvVerifiedPayment = bdvVerifiedPayments.at(-1);

  // Post-sale Receipt Modal
  const [resumedDraftId, setResumedDraftId] = useState<string | null>(null);
  const [heldDrafts, setHeldDrafts] = useState<HeldPosDraft[]>([]);
  const [heldScope, setHeldScope] = useState<string | null>(null);
  const [heldError, setHeldError] = useState('');
  const [heldListOpen, setHeldListOpen] = useState(false);
  const holdKey = heldPosKey(activeCompanyId, currentUser?.uid || '');
  const [lastSale, setLastSale] = useState<Sale | null>(null);
  const invoiceDraftKey = `nexoss.invoice.v2:${activeCompanyId}:${invoicePrefix}`;

  const manageInvoice = async (draftId: string, action: 'status' | 'release' | 'recover', invoice?: string) => {
    const response = await fetch('/api/invoices/next', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: invoicePrefix, draftId, action, invoice }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      setInvoiceRecovery(payload.recovery || null);
      throw new Error(payload.error || 'No se pudo confirmar el número.');
    }
    setInvoiceRecovery(null);
    return payload as { status: string; numero_factura?: string };
  };

  React.useEffect(() => {
    let active = true;
    setInvoiceNumber('');
    setInvoiceNumberError('');
    setInvoiceKeyReady(false);
    try {
      const draftId = sessionStorage.getItem(invoiceDraftKey);
      if (!draftId) setInvoiceKeyReady(true);
      else void manageInvoice(draftId, 'status').then(payload => {
        if (!active) return;
        if (payload.status === 'issued') {
          if (holdKey) {
            try {
              const rows=readHeldPosDrafts(sessionStorage,holdKey).filter(row=>row.id!==draftId);
              saveHeldPosDrafts(sessionStorage,holdKey,rows);
              setHeldDrafts(rows);
            } catch {setHeldError('La factura ya fue emitida; no se pudo actualizar la lista de espera.');}
          }
          sessionStorage.removeItem(invoiceDraftKey);
          setInvoiceNumberError(`La factura ${payload.numero_factura} ya quedó emitida. Revísala en el historial.`);
        } else if (payload.status === 'cancelled') {
          sessionStorage.removeItem(invoiceDraftKey);
          setInvoiceNumberError('La otra caja liberó este número. Verifica el estado en Cashea antes de iniciar otra venta.');
        } else if (payload.status === 'held') setInvoiceNumber(payload.numero_factura || '');
      }).catch(error => { if (active) setInvoiceNumberError(error.message); })
        .finally(() => { if (active) setInvoiceKeyReady(true); });
    } catch {
      setInvoiceNumberError('Habilita el almacenamiento de sesión antes de facturar.');
    }
    return () => { active = false; };
  }, [invoiceDraftKey]);

  const releaseInvoiceNumber = async () => {
    if (!invoiceKeyReady || invoiceRequest.current || finalizingRef.current) return;
    if (!window.confirm('Libera este número solo si no lo usaste en Cashea o si ya cancelaste esa orden allí. ¿Liberar?')) return;
    invoiceRequest.current = true;
    try {
      const draftId = sessionStorage.getItem(invoiceDraftKey);
      if (!draftId) return;
      const result = await manageInvoice(draftId, 'release');
      if (result.status !== 'released' && result.status !== 'issued') throw new Error('No se confirmó la liberación.');
      sessionStorage.removeItem(invoiceDraftKey);
      setInvoiceNumber('');
      setInvoiceNumberError(result.status === 'issued' ? `La factura ${result.numero_factura} ya fue emitida.` : 'Número liberado sin emitir.');
    } catch (error) {
      setInvoiceNumberError(error instanceof Error ? error.message : 'No se confirmó el número.');
    } finally { invoiceRequest.current = false; }
  };

  const recoverInvoiceNumber = async () => {
    if (!invoiceRecovery || invoiceRequest.current || finalizingRef.current) return;
    if (!window.confirm(`Verifica con la otra caja y con Cashea que ${invoiceRecovery.numero_factura} no se usó o que la orden está cancelada. ¿Liberar ese número?`)) return;
    invoiceRequest.current = true;
    try {
      await manageInvoice(invoiceRecovery.revision, 'recover', invoiceRecovery.numero_factura);
      setInvoiceNumberError('Número liberado. Puedes volver a pulsar Facturar.');
    } catch (error) {
      setInvoiceNumberError(error instanceof Error ? error.message : 'No se pudo liberar el número.');
    } finally { invoiceRequest.current = false; }
  };

  // Billing View Mode when cart has items: 'expanded' (wide principal workbench) | 'split' | 'fullscreen'
  const [billingViewMode, setBillingViewMode] = useState<'expanded' | 'split' | 'fullscreen'>('expanded');

  // Mobile Active View: 'catalog' | 'billing' (optimizes phone screens)
  const [mobileActiveView, setMobileActiveView] = useState<'catalog' | 'billing'>('catalog');

  // Extract unique brands and types
  const brands = useMemo(() => {
    const list = Array.from(new Set(products.map((p) => p.marca).filter(Boolean))).sort();
    return ['Todas', ...list];
  }, [products]);

  const shoeTypes = useMemo(() => {
    if (!isFootwear) return ['Todos'];
    const requestedTypes = [
      'Botines Fútbol Campo', 'Fútbol Campo', 'Micro Tacos', 'Futsala', 'Running',
      'Béisbol', 'Béisbol Gancho', 'Casual', 'Deportivo', 'Botas', 'Tacones',
      'Sandalias', 'Mocasines', 'Infantil', 'Otros',
    ];
    const existing = products.map((p) => p.tipo).filter(Boolean);
    return ['Todos', ...Array.from(new Set([...requestedTypes, ...existing]))];
  }, [products, isFootwear]);
  const productCategories = useMemo(
    () => Array.from(new Set(products.map((product) => String(product.categoria || '').trim()).filter(Boolean))).sort(),
    [products],
  );

  const availableProducts = useMemo(() => products.filter(product =>
    product?.activo && product.clasificacion_inventario !== 'Materia prima'
    && product.clasificacion_inventario !== 'Productos en proceso'), [products]);
  const variantOptions = useMemo(() => {
    if (isFootwear) {
      const byType = availableProducts.filter(p =>
        (selectedCategory === 'Todas' || (p.categoria || 'Calzado') === selectedCategory) && matchesType(p.tipo, selectedType));
      return ['Todas', ...descendingFootwearTags(byType)];
    }
    const variants = Array.from(new Set(products.map(product => catalogVariantLabel(product.talla)).filter(Boolean))).sort();
    return ['Todas', ...variants];
  }, [products, availableProducts, isFootwear, selectedCategory, selectedType]);

  const scannedProduct = chooseSizeAfterScan && scannedProductId
    ? availableProducts.find(product => product.id === scannedProductId)
    : undefined;
  const scannedSizes = useMemo(() => scannedProduct
    ? availableScannedFootwearSizes(scannedProduct, availableProducts)
    : null, [scannedProduct, availableProducts]);

  // Filtered Products
  const filteredProducts = useMemo(() => {
    const query = (searchQuery || '').toLowerCase().trim();
    const matches = availableProducts.filter((p) => {
      const nombre = (p.nombre || '').toLowerCase();
      const modelo = (p.modelo || '').toLowerCase();
      const sku = (p.sku || '').toLowerCase();
      const barcode = String(p.codigo_barras || '').toLowerCase();
      const color = (p.color || '').toLowerCase();
      const marca = (p.marca || '').toLowerCase();
      const talla = catalogVariantLabel(p.talla);

      const matchSearch =
        !query ||
        nombre.includes(query) ||
        modelo.includes(query) ||
        sku.includes(query) ||
        barcode.includes(query) ||
        color.includes(query) ||
        marca.includes(query) ||
        talla.toLowerCase().includes(query);

      const matchCategory =
        selectedCategory === 'Todas' || (p.categoria || 'Calzado') === selectedCategory;

      const matchBrand = selectedBrand === 'Todas' || (p.marca || '') === selectedBrand;
      const matchType = matchesType(p.tipo, selectedType);
      const matchSize = selectedSize === 'Todas' || talla === selectedSize;

      return matchCategory && matchSearch && matchBrand && matchType && matchSize;
    });
    return isFootwear ? orderFootwearCatalog(matches) : matches;
  }, [availableProducts, isFootwear, searchQuery, selectedCategory, selectedBrand, selectedType, selectedSize]);

  const groupedModels = useMemo(() => chooseSizeAfterScan
    ? groupFootwearModels(scannedSizes ?? filteredProducts, availableProducts)
    : [], [chooseSizeAfterScan, scannedSizes, filteredProducts, availableProducts]);

  // Cart Calculations
  const subtotalUsd = useMemo(() => {
    return cart.reduce((sum, item) => {
      const unitPrice = item.customPrice !== undefined ? item.customPrice : item.product.precio;
      return sum + unitPrice * item.quantity;
    }, 0);
  }, [cart]);

  const discountUsd = useMemo(() => {
    if (discountType === 'percent') {
      return (subtotalUsd * (discountValue || 0)) / 100;
    }
    if (discountType === 'fixed') {
      return Math.min(subtotalUsd, discountValue || 0);
    }
    return 0;
  }, [subtotalUsd, discountType, discountValue]);

  const taxableOrGrossAfterDiscount = useMemo(() => Math.max(0, subtotalUsd - discountUsd), [subtotalUsd, discountUsd]);

  // Cuando el precio ya contiene IVA, el impuesto se extrae del precio final:
  // base = total / 1.16 e IVA = total - base. Nunca se suma otro 16%.
  const ivaUsd = useMemo(() => {
    if (!applyIva) return 0;
    if (ivaIncluded) return taxableOrGrossAfterDiscount * (ivaPercent / (100 + ivaPercent));
    return taxableOrGrossAfterDiscount * (ivaPercent / 100);
  }, [taxableOrGrossAfterDiscount, applyIva, ivaIncluded, ivaPercent]);

  const totalUsd = Math.max(
    0,
    ivaIncluded && applyIva
      ? taxableOrGrossAfterDiscount
      : taxableOrGrossAfterDiscount + ivaUsd
  );
  const totalBs = totalUsd * effectiveExchangeRate;
  const totalCartQuantity = useMemo(() => cart.reduce((sum, item) => sum + item.quantity, 0), [cart]);

  // Add to Cart

  const handleBarcodeScan = (rawCode: string, fromCamera = false) => {
    const code = String(rawCode || '').replace(/\s+/g, '').trim().toUpperCase();
    if (!code) return;
    if (catalogStatus !== 'ready') {
      setSearchQuery(code);
      return;
    }
    const matches = findProductsByBarcode(products, code);
    setScannedProductId(null);
    if (matches.length === 0) {
      // Enter keeps ordinary text searches as filters, not failed scans.
      if (!fromCamera && !/^(?:NX-[A-Z0-9]+-[A-F0-9]{8}|NX[0-9]+|[0-9]{8}|[0-9]{12,14})$/.test(code)) return;
      setBarcodeNotice(`No hay un producto registrado con el código ${code}. Asígnalo desde Inventario.`);
      setSearchQuery(code);
      return;
    }
    if (matches.length > 1) {
      setBarcodeNotice('Este código está asignado a más de un producto. Corrige los códigos duplicados en Inventario.');
      return;
    }
    const product = matches[0];
    if (chooseSizeAfterScan && isFootwearCatalogProduct(product) && availableProducts.includes(product)) {
      setScannedProductId(product.id);
      setMobileActiveView('catalog');
      if (billingViewMode === 'fullscreen') setBillingViewMode('split');
      setSearchQuery('');
      setBarcodeNotice('');
      return;
    }
    if (product.stock <= 0) {
      setBarcodeNotice(`${product.nombre} está sin existencias.`);
      return;
    }
    handleAddToCart(product);
    setBarcodeNotice(`Agregado: ${product.nombre}${product.talla ? ` · ${industry.variantLabel} ${product.talla}` : ''}`);
    setSearchQuery('');
  };

  const handleAddToCart = (product: ShoeProduct) => {
    if (product.stock <= 0) return;

    setCart((prev) => {
      const existing = prev.find((item) => item.product.id === product.id);
      if (existing) {
        if (existing.quantity >= product.stock) {
          return prev; // cannot exceed available stock
        }
        return prev.map((item) =>
          item.product.id === product.id
            ? { ...item, quantity: item.quantity + 1 }
            : item
        );
      }
      return [
        ...prev,
        {
          product,
          quantity: 1,
          customPrice: product.precio,
          customCost: product.costo,
        },
      ];
    });
  };

  const handleUpdateQuantity = (productId: string, delta: number) => {
    if (cart.length === 1 && cart[0].product.id === productId && cart[0].quantity + delta <= 0) {
      handleClearCart();
      return;
    }
    setCart((prev) => {
      return prev
        .map((item) => {
          if (item.product.id === productId) {
            const newQty = item.quantity + delta;
            if (newQty <= 0) return null;
            if (newQty > item.product.stock) return item;
            return { ...item, quantity: newQty };
          }
          return item;
        })
        .filter(Boolean) as CartItem[];
    });
  };

  const handleUpdateItemPrice = (productId: string, newPrice: number) => {
    setCart((prev) =>
      prev.map((item) =>
        item.product.id === productId
          ? { ...item, customPrice: Math.max(0, newPrice) }
          : item
      )
    );
  };

  const handleUpdateItemCost = (productId: string, newCost: number) => {
    setCart((prev) =>
      prev.map((item) =>
        item.product.id === productId
          ? { ...item, customCost: Math.max(0, newCost) }
          : item
      )
    );
  };

  const handleResetItemPricing = (productId: string) => {
    setCart((prev) =>
      prev.map((item) =>
        item.product.id === productId
          ? { ...item, customPrice: item.product.precio, customCost: item.product.costo }
          : item
      )
    );
  };

  const handleRemoveFromCart = (productId: string) => {
    if (cart.length === 1 && cart[0].product.id === productId) {
      handleClearCart();
      return;
    }
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
  };

  const handleClearCart = () => {
    setResumedDraftId(null);
    setCreditDays(15);
    setBarcodeNotice('');
    setCart([]);
    setCustomerName('');
    setCustomerLastName('');
    setCustomerRif('');
    setCustomerPhone('');
    setCustomerEmail('');
    setDiscountType('none');
    setDiscountValue(0);
    setApplyIva(false);
    setIvaIncluded(true);
    setMixedPayments([]);
    setIsMixedPaymentOpen(false);
    setSingleVoucher('');
    setMixedVoucher('');
    setCasheaVoucher('');
    setMixedAccount('');
    setCasheaInitialMode('percent');
    setCasheaInitialUsd('');
    setShowBdvModal(false);
    setTransfer(emptySaleTransfer);
    setMixedTransferOpen(false);
    setTransferAmount('');
    setSinglePaymentAccount(current => current === BANK_TRANSFER || current.toLowerCase().includes('cashea') ? 'Efectivo USD' : current);
    setEditingPricingId(null);
    setMobileActiveView('catalog');
  };

  const resetForHeld = () => {
    handleClearCart();
    setCustomerAddress('');
    setDeliveryOrder('');
    setCustomerContactStatus('');
    setPaymentCondition('contado');
    setCustomSaleRate('');
    setIsCustomSaleRate(false);
    setInvoiceDate(getTodayVenezuela());
    setIsCasheaSplitOpen(false);
    setCasheaDownPercent(40);
    setCasheaInstallments(3);
    setCasheaDownAccount('Punto de Venta');
    setSinglePaymentAccount('Efectivo USD');
  };

  // Parking is client-side only: no fiscal number, no stock movement, no payment.
  // The current tab's session storage is scoped to authenticated company and cashier.
  useEffect(() => {
    setHeldScope(null);
    setHeldDrafts([]);
    setHeldError('');
    setHeldListOpen(false);
    resetForHeld();
    if (!holdKey) return;
    try { setHeldDrafts(readHeldPosDrafts(sessionStorage, holdKey)); setHeldScope(holdKey); }
    catch { setHeldError('No se pudieron leer las ventas en espera. No se modificarán.'); }
  }, [holdKey]);
  const canEditHeld = !!holdKey && heldScope === holdKey && !finalizingRef.current && !invoiceRequest.current;
  const parkSale = () => {
    if (!holdKey || !canEditHeld || !cart.length) return;
    try {
      if (holdBlocked({ready:invoiceKeyReady, pendingSubmission:!!sessionStorage.getItem(invoiceDraftKey)||!!invoiceNumber||!!invoiceRecovery,
        paymentStarted:!!mixedPayments.length||!!singleVoucher.trim()||!!mixedVoucher.trim()||!!casheaVoucher.trim()||!!transfer.reference.trim(),
        activeModal:showBdvModal||isCasheaSplitOpen||mixedTransferOpen})) {
        setHeldError('No pongas en espera una venta con cobro iniciado, referencia o emisión pendiente. Termina o revisa el cobro primero.');
        return;
      }
      if (!window.confirm('Confirma que no has recibido ningún pago por esta venta. ¿Poner en espera sin cobrar?')) return;
      const draft:HeldPosDraft={id:resumedDraftId || crypto.randomUUID(),savedAt:new Date().toISOString(),lines:cart.map(i=>({productId:i.product.id,quantity:i.quantity,customPrice:i.customPrice,customCost:i.customCost})),
        customerName,customerLastName,customerRif,customerPhone,customerEmail,customerAddress,deliveryOrder,discountType,discountValue,applyIva,ivaIncluded,paymentCondition,creditDays,customSaleRate,isCustomSaleRate,invoiceDate};
      const rows=[...readHeldPosDrafts(sessionStorage,holdKey).filter(row=>row.id!==draft.id),draft];
      saveHeldPosDrafts(sessionStorage,holdKey,rows);
      setHeldDrafts(rows);setHeldError('');resetForHeld();setBillingViewMode('expanded');setHeldListOpen(true);
    } catch(error) { setHeldError(error instanceof Error?error.message:'No se pudo guardar la venta. El carrito sigue abierto.'); }
  };
  const resumeSale = (id:string) => {
    if (!holdKey||!canEditHeld||cart.length||!invoiceKeyReady||!posCheckoutReady) return;
    try {
      if(sessionStorage.getItem(invoiceDraftKey)||invoiceNumber||invoiceRecovery) throw new Error('Revisa la emisión anterior antes de retomar otra venta.');
      const rows=readHeldPosDrafts(sessionStorage,holdKey);
      const d=rows.find(r=>r.id===id);if(!d)return;
      const restored=restoreHeldPosLines(d,products);
      // Keep the parked snapshot until server confirms issuance. A reload while active retains it.
      resetForHeld();setResumedDraftId(d.id);setCart(restored);setHeldDrafts(rows);setHeldError('');
      setCustomerName(d.customerName);setCustomerLastName(d.customerLastName);setCustomerRif(d.customerRif);setCustomerPhone(d.customerPhone);setCustomerEmail(d.customerEmail);setCustomerAddress(d.customerAddress);setDeliveryOrder(d.deliveryOrder);
      setDiscountType(d.discountType);setDiscountValue(d.discountValue);setApplyIva(d.applyIva);setIvaIncluded(d.ivaIncluded);setPaymentCondition(d.paymentCondition);setCreditDays(allowShortCredit?d.creditDays:15);setCustomSaleRate(d.customSaleRate);setIsCustomSaleRate(d.isCustomSaleRate);
      // A parked draft is not a fiscal document; always issue with current date and rate unless user explicitly changes them.
      setInvoiceDate(getTodayVenezuela());setIsCustomSaleRate(false);setCustomSaleRate('');
      setMobileActiveView('billing');setBillingViewMode('expanded');setHeldListOpen(false);
    } catch(error) {setHeldError(error instanceof Error?error.message:'No se pudo retomar la venta.');}
  };
  const discardHeldSale=(id:string)=>{
    if(!holdKey||!canEditHeld||id===resumedDraftId||!window.confirm('¿Eliminar solo este borrador sin emitir?'))return;
    try{const rows=readHeldPosDrafts(sessionStorage,holdKey).filter(r=>r.id!==id);saveHeldPosDrafts(sessionStorage,holdKey,rows);setHeldDrafts(rows);setHeldError('');}
    catch{setHeldError('No se pudo eliminar el borrador.');}
  };

  // Mixed Payment Helper
  const totalPaidUsd = useMemo(() => {
    return mixedPayments.reduce((acc, p) => acc + p.monto_equivalente_usd, 0);
  }, [mixedPayments]);

  const remainingToPayUsd = Math.max(0, totalUsd - totalPaidUsd);
  const bdvExpectedAmount = pendingCasheaBdv?.monto ??
    (isMixedPaymentOpen ? remainingToPayUsd : totalUsd) * effectiveExchangeRate;

  const handleAddMixedPayment = (accountName: string, amountInput: number, ref?: string, voucher?: string) => {
    const acc = paymentAccounts.find((a) => a.nombre === accountName);
    if (!acc || amountInput <= 0) return;

    let eqUsd = 0;
    if (acc.moneda === 'Bs') {
      eqUsd = effectiveExchangeRate > 0 ? amountInput / effectiveExchangeRate : 0;
    } else {
      eqUsd = amountInput;
    }

    const newPayment: SalePayment = {
      id: `pay-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
      cuenta: acc.nombre,
      moneda: acc.moneda,
      monto: amountInput,
      tasa: acc.moneda === 'Bs' ? effectiveExchangeRate : 1,
      monto_equivalente_usd: eqUsd,
      referencia: ref || undefined,
      referencia_pos: voucher,
    };

    setMixedPayments((prev) => [...prev, newPayment]);
  };

  const handleBdvVerified = (result: BdvVerificationResponse) => {
    const reference = result.referencia.trim();
    const amount = result.monto_bs;
    if (!bdvAccount || !Number.isFinite(amount) || amount <= 0 || effectiveExchangeRate <= 0 || !reference) {
      alert('El pago fue verificado, pero no se pudo agregar. Revisa la cuenta de Pago Móvil BDV y la tasa de la venta.');
      return;
    }
    if (mixedPayments.some(payment => bdvAccounts.some(account => account.nombre === payment.cuenta) && payment.referencia === reference)) {
      alert('Esta referencia ya está en el cobro. No se agregó otra vez.');
      return;
    }
    if (pendingCasheaBdv && (cents(amount) !== cents(pendingCasheaBdv.monto) ||
        effectiveExchangeRate !== pendingCasheaBdv.tasa)) {
      alert('El pago fue verificado, pero no coincide con la inicial de Cashea indicada. No se agregó al cobro.');
      return;
    }
    if (cents(amount) > cents(bdvExpectedAmount)) {
      alert('El pago fue verificado, pero supera el saldo de la factura y no se agregó.');
      return;
    }
    const payment: CheckoutPayment = {
      id: `pay-bdv-${crypto.randomUUID()}`,
      cuenta: bdvAccount.nombre,
      moneda: 'Bs',
      monto: amount,
      tasa: effectiveExchangeRate,
      monto_equivalente_usd: amount / effectiveExchangeRate,
      referencia: reference,
      bdvApprovalCode: result.codigo_aprobacion || 'Aprobado',
    };
    setMixedPayments(prev => pendingCasheaBdv
      ? prev.map(row => row.id === pendingCasheaBdv.id ? payment : row)
      : [...(isMixedPaymentOpen ? prev : []), payment]);
    setIsMixedPaymentOpen(true);
    setShowBdvModal(false);
  };

  const handleRemoveMixedPayment = (id: string) => {
    setMixedPayments((prev) => prev.filter((p) => p.id !== id));
  };

  const casheaSplit = calculateCasheaSplit(totalUsd, casheaInitialMode === 'usd'
    ? { mode: 'usd', value: casheaInitialUsd }
    : { mode: 'percent', value: casheaDownPercent }, casheaInstallments);
  const casheaDownAccounts = accounts.filter((account) => !account.nombre.toLowerCase().includes('cashea'));
  const selectedDownAccount = casheaDownAccounts.find((account) => account.nombre === casheaDownAccount)
    || casheaDownAccounts[0];
  const appliedCasheaPayments = mixedPayments.filter((payment) => payment.cuenta.toLowerCase().includes('cashea'));
  const appliedCasheaUsd = appliedCasheaPayments.reduce((sum, payment) => sum + payment.monto_equivalente_usd, 0);
  const appliedInitialUsd = mixedPayments.filter((payment) => !payment.cuenta.toLowerCase().includes('cashea'))
    .reduce((sum, payment) => sum + payment.monto_equivalente_usd, 0);
  const casheaNeedsVoucher = !!casheaSplit?.initialUsd && isPointOfSaleAccount(selectedDownAccount?.nombre);
  const casheaCanApply = !!casheaSplit && (casheaSplit.initialUsd === 0 || !!selectedDownAccount)
    && (!casheaNeedsVoucher || !!normalizePointOfSaleReference(casheaVoucher));

  // The actual payment amounts use the same split shown in the preview.
  const handleApplyCasheaPlan = () => {
    if (!casheaEnabled || !casheaSplit || !casheaCanApply) return;
    const { initialUsd: downUsd, pendingUsd: casheaPendingUsd, installmentUsd, initialPercent } = casheaSplit;
    const downAcc = selectedDownAccount;
    if (bdvVerifiedPayment && (!downAcc || bdvVerifiedPayments.some(payment =>
        payment.cuenta !== downAcc.nombre || payment.tasa !== effectiveExchangeRate) ||
        cents(bdvVerifiedPayments.reduce((sum, payment) => sum + payment.monto_equivalente_usd, 0)) !== cents(downUsd) ||
        mixedPayments.some(payment => !payment.bdvApprovalCode && !payment.cuenta.toLowerCase().includes('cashea')))) {
      alert('La inicial de Cashea no coincide con el Pago Móvil verificado. Revisa la cuenta y el monto para no duplicarlo.');
      return;
    }
    const isDownBs = downAcc?.moneda === 'Bs';
    const downAmount = isDownBs ? Number((downUsd * effectiveExchangeRate).toFixed(2)) : downUsd;

    const initialPay: SalePayment | null = downAcc && downUsd > 0 ? {
      id: `pay-inicial-${Date.now()}`,
      cuenta: downAcc.nombre,
      moneda: downAcc.moneda,
      monto: downAmount,
      tasa: isDownBs ? effectiveExchangeRate : 1,
      monto_equivalente_usd: downUsd,
      referencia: casheaInitialMode === 'usd' ? `Inicial $${downUsd.toFixed(2)} USD Cashea` : `Inicial ${initialPercent}% Cashea`,
      referencia_pos: casheaNeedsVoucher ? normalizePointOfSaleReference(casheaVoucher) || undefined : undefined,
      estado_liquidacion: 'conciliado_en_banco',
    } : null;

    const casheaPay: SalePayment = {
      id: `pay-cashea-${Date.now() + 1}`,
      cuenta: 'Cashea',
      moneda: 'USD',
      monto: casheaPendingUsd,
      tasa: 1,
      monto_equivalente_usd: casheaPendingUsd,
      referencia: `Financiamiento ${casheaInstallments} Cuotas`,
      estado_liquidacion: 'pendiente_banco',
      numero_cuotas: casheaInstallments,
      monto_cuota_usd: installmentUsd,
      porcentaje_inicial: initialPercent,
    };

    setMixedPayments(bdvVerifiedPayment ? [...bdvVerifiedPayments, casheaPay]
      : initialPay ? [initialPay, casheaPay] : [casheaPay]);
    setCasheaVoucher('');
    setIsMixedPaymentOpen(true);
    setIsCasheaSplitOpen(false);
  };

  const loadCustomerContacts = async () => {
    try {
      const response = await fetch('/api/contacts?tipo=cliente');
      if (!response.ok) return;
      const data = await response.json();
      setCustomerContacts(Array.isArray(data?.contacts) ? data.contacts : []);
    } catch (error) {
      console.warn('No se pudo cargar el directorio de clientes:', error);
    }
  };

  const applyCustomerSuggestion = (value: string) => {
    const normalized = value.trim().toLocaleLowerCase('es');
    const matches = customerContacts.filter((contact) => {
      const fullName = [contact.nombre, contact.apellido].filter(Boolean).join(' ').trim().toLocaleLowerCase('es');
      return fullName === normalized || String(contact.trade_name || '').trim().toLocaleLowerCase('es') === normalized;
    });
    if (matches.length !== 1) return;
    const contact = matches[0];
    setCustomerName(contact.nombre || value);
    setCustomerLastName(contact.apellido || '');
    setCustomerRif(contact.documento || '');
    setCustomerPhone(contact.telefono || '');
    setCustomerEmail(contact.correo || '');
    setCustomerAddress(contact.direccion || '');
  };
  const lookupCustomerByDocument = async (): Promise<boolean> => {
    const document = customerRif.trim();
    if (!document) return false;
    try {
      const response = await fetch(`/api/contacts?tipo=cliente&documento=${encodeURIComponent(document)}`);
      if (!response.ok) return false;
      const data = await response.json();
      const contact = data?.contact;
      if (contact) {
        setCustomerName(contact.nombre || '');
        setCustomerLastName(contact.apellido || '');
        setCustomerPhone(contact.telefono || '');
        setCustomerEmail(contact.correo || '');
        setCustomerAddress(contact.direccion || '');
        return true;
      }
    } catch (error) {
      console.warn('No se pudo consultar el directorio de clientes:', error);
    }
    return false;
  };

  // Guarda el cliente automáticamente al completar documento y nombre.
  const saveCustomerContact = async () => {
    const document = customerRif.trim();
    const name = customerName.trim();
    if (!document || !name || name.toLowerCase() === 'consumidor final') return;
    setCustomerContactStatus('Guardando cliente…');
    try {
      const response = await fetch('/api/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo: 'cliente', documento: document, nombre: name, apellido: customerLastName.trim(), telefono: customerPhone.trim(), correo: customerEmail.trim(), direccion: customerAddress.trim() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result?.success !== true) {
        const message = typeof result?.error === 'string' ? result.error : 'No se pudo guardar el cliente.';
        setCustomerContactStatus(message);
        console.warn('[Clientes] Registro rechazado:', response.status, message);
        return;
      }
      setCustomerContactStatus('Cliente guardado automáticamente.');
    } catch (error) {
      setCustomerContactStatus('No se pudo conectar con el directorio de clientes.');
      console.warn('No se pudo guardar el cliente en el directorio:', error);
    }
  };

  // Finalize Sale
  const handleFinalizeSale = async () => {
    if (cart.length === 0 || finalizingRef.current || invoiceRequest.current || !invoiceKeyReady) return;

    // A crédito no recibe dinero en caja: la venta queda registrada con saldo pendiente.
    let finalPayments: SalePayment[] = [];
    if (paymentCondition === 'credito') {
      finalPayments = [];
    } else if (isMixedPaymentOpen) {
      if (appliedCasheaPayments.length && Math.round(totalPaidUsd * 100) !== Math.round(totalUsd * 100)) {
        alert('Los pagos de Cashea no coinciden con el total. Revisa y vuelve a aplicar la división antes de facturar.');
        return;
      }
      if (Math.abs(totalPaidUsd - totalUsd) > 0.1 && totalPaidUsd < totalUsd) {
        alert(`Falta por cubrir $${(totalUsd - totalPaidUsd).toFixed(2)} para completar el pago.`);
        return;
      }
      if (bdvVerifiedPayment && (bdvVerifiedPayments.some(payment => payment.tasa !== effectiveExchangeRate) ||
          cents(totalPaidUsd) !== cents(totalUsd))) {
        alert('El cobro no coincide con el total o la tasa de la factura. Revisa el pago verificado y el saldo antes de facturar.');
        return;
      }
      finalPayments = mixedPayments.map(({ bdvApprovalCode: _verification, ...payment }) => payment);
    } else if (singlePaymentAccount === BANK_TRANSFER) {
      const payment = buildSaleTransfer(`pay-${Date.now()}`, transfer, transfer.currency === 'Bs' ? totalBs : totalUsd, effectiveExchangeRate);
      if (!payment) { alert('Completa banco receptor, referencia, moneda y tasa de la transferencia.'); return; }
      finalPayments = [payment];
    } else {
      // Single payment method
      const acc = accounts.find((a) => a.nombre === singlePaymentAccount);
      const isBs = acc?.moneda === 'Bs';
      finalPayments = [
        {
          id: `pay-${Date.now()}`,
          cuenta: singlePaymentAccount,
          moneda: isBs ? 'Bs' : 'USD',
          monto: isBs ? totalBs : totalUsd,
          tasa: isBs ? effectiveExchangeRate : 1,
          monto_equivalente_usd: totalUsd,
          referencia_pos: isPointOfSaleAccount(singlePaymentAccount) ? normalizePointOfSaleReference(singleVoucher) || undefined : undefined,
        },
      ];
    }

    if (!casheaEnabled && finalPayments.some(payment => isCasheaAccount(payment.cuenta))) {
      alert('Cashea no está disponible para esta empresa. Cambia el método de cobro antes de emitir.'); return;
    }
    const voucherError = validatePointOfSaleReferences(finalPayments);
    if (voucherError) { alert(voucherError); return; }

    const saleCondition = finalPayments.some(p => p.cuenta.toLowerCase().includes('cashea')) ? 'credito' : paymentCondition;
    const transferError = validateSaleTransfers(finalPayments, totalUsd, effectiveExchangeRate, saleCondition);
    if (transferError) { alert(transferError); return; }

    const saleItems: SaleItem[] = cart.map((item) => {
      const unitPrice = item.customPrice !== undefined ? item.customPrice : item.product.precio;
      const unitCost = item.customCost !== undefined ? item.customCost : item.product.costo;
      return {
        producto_id: item.product.id,
        nombre_producto: item.product.nombre,
        sku: item.product.sku,
        talla: item.product.talla,
        marca: item.product.marca,
        cantidad: item.quantity,
        precio_unitario: unitPrice,
        costo_unitario: unitCost,
        subtotal: unitPrice * item.quantity,
      };
    });

    const finalSaleDate = createSaleTimestamp(invoiceDate);

    let newSale: Sale;
    finalizingRef.current = true;
    setIsFinalizing(true);
    try {
      // This key only deduplicates the POST; it does not reserve a number.
      const saleId = sessionStorage.getItem(invoiceDraftKey) || resumedDraftId || crypto.randomUUID();
      sessionStorage.setItem(invoiceDraftKey, saleId);
      newSale = await recordSale({
      numero_factura: invoiceNumber,
      cliente_nombre: customerName.trim() || 'Consumidor Final',
      cliente_apellido: customerLastName.trim() || '',
      cliente_rif: customerRif.trim() || undefined,
      cliente_telefono: customerPhone.trim() || undefined,
      cliente_correo: customerEmail.trim() || undefined,
      cliente_direccion: customerAddress.trim() || undefined,
      orden_entrega: deliveryOrder.trim() || undefined,
      condicion_pago: saleCondition,
      ...(allowShortCredit && paymentCondition === 'credito' && creditDays === 7 ? { plazo_credito_dias: 7 as const } : {}),
      items: saleItems,
      subtotal_usd: subtotalUsd,
      descuento_usd: discountUsd,
      aplica_iva: applyIva,
      iva_incluido: applyIva ? ivaIncluded : false,
      porcentaje_iva: applyIva ? ivaPercent : 0,
      iva_monto_usd: ivaUsd,
      total_usd: totalUsd,
      total_bs: totalBs,
      tasa_cambio: effectiveExchangeRate,
      pagos: finalPayments,
      fecha: finalSaleDate,
      usuario: userRole === 'admin' ? 'Admin' : 'Cajera',
      }, saleId);
      sessionStorage.removeItem(invoiceDraftKey);
    } catch (error) {
      console.error('Venta rechazada por el servidor:', error);
      const failure = error as Error & { recovery?: { numero_factura: string; revision: string }; checkoutChanged?: boolean };
      setInvoiceRecovery(failure.recovery || null);
      if (failure.checkoutChanged) {
        sessionStorage.removeItem(invoiceDraftKey);
        setInvoiceNumber('');
      }
      const message = error instanceof Error ? error.message : 'No se pudo registrar la venta. Intenta nuevamente.';
      setInvoiceNumberError(message);
      if (!failure.recovery) alert(message);
      finalizingRef.current = false;
      setIsFinalizing(false);
      return;
    }

    if (holdKey && resumedDraftId) {
      try {
        const rows=readHeldPosDrafts(sessionStorage,holdKey).filter(row=>row.id!==resumedDraftId);
        saveHeldPosDrafts(sessionStorage,holdKey,rows);
        setHeldDrafts(rows);
      } catch { setHeldError('Factura emitida; no se pudo actualizar la lista de espera.'); }
    }

    // Guarda/actualiza el cliente por cédula o RIF para autocompletarlo en próximas facturas y equipos.
    if (customerRif.trim() && customerName.trim() && customerName.trim() !== 'Consumidor Final') {
      // El directorio de clientes no forma parte de la transacción de venta. Se guarda
      // en segundo plano para que una petición secundaria no retrase el comprobante.
      void fetch('/api/contacts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo: 'cliente', documento: customerRif.trim(), nombre: customerName.trim(), apellido: customerLastName.trim(), telefono: customerPhone.trim(), correo: customerEmail.trim(), direccion: customerAddress.trim() }),
      }).catch((error) => console.warn('No se pudo guardar el cliente en el directorio:', error));
    }

    setExchangeRateForDate(invoiceDate, effectiveExchangeRate);

    // Confetti celebration
    try {
      confetti({
        particleCount: 80,
        spread: 70,
        origin: { y: 0.6 },
      });
    } catch {
      // fallback safe
    }

    // Reset Form & open receipt
    if (resumedDraftId) resetForHeld(); else handleClearCart();
    setInvoiceDate(getTodayVenezuela());
    setLastSale(newSale);
    finalizingRef.current = false;
    setIsFinalizing(false);
    setInvoiceNumber('');
    setInvoiceNumberError('');
  };

  return (
    <div ref={posLayoutRef} data-compact-mobile-pos={isMakdCompany ? '' : undefined}
      className={`w-full min-w-0 max-w-none mx-0 px-2 sm:px-4 lg:px-5 ${isMakdCompany ? 'space-y-2 sm:space-y-4' : 'space-y-4'}`}>
      {isMakdCompany && (
        <header className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-1 py-1.5 sm:hidden">
          <h1 className="font-black text-slate-900">Ventas y facturación</h1>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-800">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-600" /> En vivo
          </span>
        </header>
      )}
      
      {/* Top Banner / Stats */}
      <div className={`${isMakdCompany ? 'hidden sm:flex' : 'flex'} flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200 shadow-xs`}>
        <div>
          <h1 className="text-base sm:text-lg font-black text-slate-900 flex items-center gap-2">
            <span>Terminal de Ventas & Facturación</span>
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold uppercase tracking-wider">
              En Vivo
            </span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {industry.posDescription}
          </p>
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-3 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
          <div className="text-left sm:text-right">
            <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">Tasa BCV del Día</span>
            <span className="text-sm sm:text-base font-mono font-black text-indigo-600">1 USD = {exchangeRate.toFixed(2)} Bs</span>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-2 space-y-2">
        <button type="button" onClick={()=>setHeldListOpen(v=>!v)} className="text-sm font-bold text-indigo-700 flex gap-2 items-center"><Clock className="w-4 h-4"/>Ventas en espera ({heldScope===holdKey?heldDrafts.length:0})</button>
        {heldError && <p role="alert" className="text-sm text-rose-700">{heldError}</p>}
        {heldListOpen && heldScope===holdKey && <div className="space-y-1">
          <p className="text-xs text-slate-500">Borradores de esta caja y pestaña. Sin facturar, sin reservar inventario. Retoma antes de cerrar la pestaña.</p>
          {!heldDrafts.length && <p className="text-sm">No hay ventas en espera.</p>}
          {heldDrafts.map(d=><div key={d.id} className="flex flex-wrap items-center gap-2 rounded border p-2">
            <span className="flex-1 text-sm">{d.customerName||'Consumidor final'} · {d.lines.reduce((a,l)=>a+l.quantity,0)} artículos · {new Date(d.savedAt).toLocaleTimeString('es-VE')}</span>
            <button type="button" className="text-indigo-700 font-bold disabled:opacity-40" disabled={!canEditHeld||!!cart.length||!invoiceKeyReady||!posCheckoutReady} onClick={()=>resumeSale(d.id)}>Retomar</button>
            <button type="button" className="text-rose-700 disabled:opacity-40" disabled={!canEditHeld||d.id===resumedDraftId} onClick={()=>discardHeldSale(d.id)}>Eliminar</button>
          </div>)}
        </div>}
      </div>
      {/* Mobile Segmented View Switcher (Optimizado para Teléfonos) */}
      <div className="lg:hidden flex items-center bg-slate-200/80 p-1 rounded-2xl text-xs font-bold w-full shadow-2xs">
        <button
          type="button"
          onClick={() => setMobileActiveView('catalog')}
          className={`min-w-0 flex-1 py-2.5 rounded-xl flex items-center justify-center gap-2 transition cursor-pointer ${isMakdCompany ? 'max-sm:py-1' : ''} ${
            mobileActiveView === 'catalog'
              ? 'bg-white text-indigo-700 shadow-sm font-black'
              : 'text-slate-600 hover:text-slate-900 font-semibold'
          }`}
        >
          <ShoppingBag className="w-4 h-4" />
          <span>{catalogStatus === 'loading' ? 'Cargando inventario…' : catalogStatus === 'error' ? 'Catálogo no disponible' : `Catálogo (${filteredProducts.length})`}</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileActiveView('billing')}
          className={`min-w-0 flex-1 py-2.5 rounded-xl flex items-center justify-center gap-2 transition cursor-pointer ${isMakdCompany ? 'max-sm:py-1' : ''} relative ${
            mobileActiveView === 'billing'
              ? 'bg-white text-indigo-700 shadow-sm font-black'
              : 'text-slate-600 hover:text-slate-900 font-semibold'
          }`}
        >
          <Receipt className="w-4 h-4" />
          <span>Factura {cart.length > 0 ? `(${totalCartQuantity} ${industry.unitLabel} • $${totalUsd.toFixed(2)})` : '(0)'}</span>
          {cart.length > 0 && (
            <span className="w-2.5 h-2.5 rounded-full bg-indigo-600 ring-2 ring-white"></span>
          )}
        </button>
      </div>

      {/* Main Grid: Catalog + Cart & Facturación */}
      <div className="grid min-w-0 grid-cols-1 lg:grid-cols-12 gap-4 xl:gap-5 items-start">
        
        {/* Shoe Catalog Column */}
        <div
          className={`min-w-0 self-stretch transition-all duration-200 ${isMakdCompany ? 'space-y-2 sm:space-y-4' : 'space-y-4'} ${
            mobileActiveView === 'billing' ? 'hidden lg:block' : 'block'
          } ${
            cart.length === 0
              ? 'lg:col-span-8'
              : billingViewMode === 'fullscreen'
              ? 'hidden'
              : billingViewMode === 'split'
              ? 'lg:col-span-7 order-2 lg:order-1'
              : 'lg:col-span-7 order-2 lg:order-1'
          }`}
        >
          
          {/* The search and hardware scanner share one field on the scrolling sales view. */}
          <div className={`sticky top-0 z-10 rounded-xl border border-slate-200 bg-white shadow-sm ${isMakdCompany ? 'p-1.5 sm:p-2.5' : 'p-2.5'}`} role="search" aria-label="Buscar productos">
            <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search aria-hidden="true" className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <input
                type="text"
                id="pos-search-input"
                aria-label="Buscar productos por nombre, marca, código de barras o variante"
                autoComplete="off"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setBarcodeNotice(''); setScannedProductId(null); }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat) {
                    e.preventDefault();
                    handleBarcodeScan(e.currentTarget.value);
                  }
                }}
                placeholder={isMakdCompany ? "Buscar modelo o código…" : `Buscar por ${industry.productLabel.toLowerCase()}, marca, código o ${industry.variantLabel.toLowerCase()}…`}
                className={`w-full pl-9 py-2.5 ${isMakdCompany ? (searchQuery ? 'pr-20 sm:pr-16' : 'pr-2 sm:pr-16') + ' max-sm:py-1' : 'pr-16'} bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white focus:ring-1 focus:ring-indigo-500`}
              />
              {searchQuery && (
                <button type="button" onClick={() => { setSearchQuery(''); setBarcodeNotice(''); }}
                  className="absolute right-3 top-2.5 px-2 py-0.5 text-xs font-bold text-slate-500 hover:text-slate-800 bg-slate-200/80 rounded-lg cursor-pointer">
                  Limpiar
                </button>
              )}
            </div>
              <BarcodeCameraButton key={activeCompanyId}
                validateCode={code => {
                  if (catalogStatus !== 'ready') return catalogStatus === 'loading' ? 'Todavía se está cargando el inventario.' : 'Vuelve a cargar el catálogo antes de escanear.';
                  const matches = findProductsByBarcode(products, code);
                  if (!matches.length) return 'El código leído no coincide con un producto del catálogo. Alinea las barras completas o usa una foto.';
                  if (matches.length > 1) return 'El código está repetido en el catálogo. Elige el producto de forma manual.';
                }}
                onScan={code => handleBarcodeScan(code, true)} />
            </div>
            {barcodeNotice && <p role="status" className="text-[11px] mt-1 text-slate-600">{barcodeNotice}</p>}
          </div>

          {scannedProduct && <section aria-label="Selección de talla" className="flex items-start justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50 p-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">{scannedProduct.nombre}</h2>
              <p role="status" className="text-xs text-slate-700">
                {scannedSizes?.length
                  ? 'Elige una talla disponible para agregarla a la factura.'
                  : 'No hay tallas disponibles de este modelo.'}
              </p>
            </div>
            <button type="button" onClick={() => { setScannedProductId(null); setBarcodeNotice(''); }}
              className="shrink-0 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-indigo-700">
              Ver todo
            </button>
          </section>}

          {/* Search & Filter Bar */}
          {!scannedProduct && isMakdCompany && (
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-1.5 sm:hidden">
              <select aria-label="Categoría" className="min-w-0 rounded-lg border border-slate-200 bg-white px-1.5 text-xs text-slate-800"
                value={selectedCategory} onChange={e => { setSelectedCategory(e.target.value); if (isFootwear) setSelectedSize('Todas'); }}>
                <option value="Todas">Categoría</option>
                {productCategories.map(category => <option key={category} value={category}>{category}</option>)}
              </select>
              <select aria-label={industry.variantLabel} className="min-w-0 rounded-lg border border-slate-200 bg-white px-1.5 text-xs text-slate-800"
                value={selectedSize} onChange={e => setSelectedSize(e.target.value)}>
                {variantOptions.map(size => <option key={size} value={size}>{size === 'Todas' ? industry.variantLabel : size}</option>)}
              </select>
              <button type="button" aria-expanded={showMoreFilters} aria-controls="pos-extra-filters"
                onClick={() => setExpandedFiltersFor(showMoreFilters ? null : activeCompanyId)}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-bold text-indigo-700">
                <SlidersHorizontal aria-hidden="true" className="h-4 w-4" /> Filtros{extraFilterCount > 0 && ` (${extraFilterCount})`}
              </button>
            </div>
          )}
          {!scannedProduct && <div id="pos-extra-filters" className={`bg-white rounded-2xl border border-slate-200 shadow-xs ${isMakdCompany
            ? `${showMoreFilters ? 'block' : 'hidden sm:block'} p-2 sm:p-4 sm:space-y-3`
            : 'p-3.5 sm:p-4 space-y-3'}`}>
            {/* Category Quick Filter Pills - Horizontally scrollable on mobile */}
            <div className={`${isMakdCompany ? 'hidden sm:flex' : 'flex'} items-center gap-1.5 pb-2.5 border-b border-slate-100 text-xs overflow-x-auto no-scrollbar scroll-smooth py-0.5`}>
              <span className="text-slate-400 font-bold mr-1 text-[11px] shrink-0 uppercase tracking-wider">Categoría:</span>
              {[{ id: 'Todas', label: 'Todas' }, ...productCategories.map((category) => ({ id: category, label: category }))].map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => { setSelectedCategory(cat.id); if (isFootwear) setSelectedSize('Todas'); }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer shrink-0 ${
                    selectedCategory === cat.id
                      ? 'bg-indigo-600 text-white font-black shadow-xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {/* Quick Filters */}
            {(isFootwear || variantOptions.length > 1) && <div role="group" aria-label={isFootwear ? 'Filtrar por talla' : 'Filtrar por variante'} className={`${isMakdCompany ? 'hidden sm:flex' : 'flex'} items-center gap-1.5 text-xs overflow-x-auto no-scrollbar py-0.5`}>
              <span className="text-slate-500 font-bold flex items-center gap-1 mr-1 text-[11px] shrink-0 uppercase tracking-wider">
                <Layers className="w-3.5 h-3.5 text-indigo-600" /> {industry.variantLabel}:
              </span>
              {variantOptions.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  aria-pressed={selectedSize === sz}
                  onClick={() => setSelectedSize(sz)}
                  className={`px-2.5 py-1 rounded-lg font-mono text-xs transition-colors cursor-pointer shrink-0 ${
                    selectedSize === sz
                      ? 'bg-indigo-600 text-white font-black shadow-2xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200 font-semibold'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>}

            {/* Filter by Brand & Type */}
            <div className={`grid grid-cols-2 gap-2.5 ${isMakdCompany ? 'sm:border-t sm:pt-2' : 'border-t pt-2'} border-slate-100`}>
              <div>
                <label htmlFor="pos-brand-filter" className="text-[10px] uppercase font-bold text-slate-500 block mb-1 tracking-wider">
                  {isFootwear ? 'Marca de Calzado' : 'Marca'}
                </label>
                <select
                  id="pos-brand-filter"
                  value={selectedBrand}
                  onChange={(e) => setSelectedBrand(e.target.value)}
                  className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:border-indigo-500 focus:bg-white"
                >
                  {brands.map((b, idx) => (
                    <option key={`pos-brand-${b}-${idx}`} value={b}>{b}</option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="pos-type-filter" className="text-[10px] uppercase font-bold text-slate-500 block mb-1 tracking-wider">
                  {isFootwear ? 'Tipo de Calzado' : 'Tipo de producto'}
                </label>
                <select
                  id="pos-type-filter"
                  value={selectedType}
                  onChange={(e) => { setSelectedType(e.target.value); if (isFootwear) setSelectedSize('Todas'); }}
                  className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:border-indigo-500 focus:bg-white"
                >
                  {shoeTypes.map((t, idx) => (
                    <option key={`pos-type-${t}-${idx}`} value={t}>{t}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-sm font-bold text-slate-900">Mercancía</h2>
            <div role="group" aria-label="Vista de la mercancía" className="flex max-w-full flex-wrap gap-1">
              {POINT_OF_SALE_CATALOG_VIEWS.map(view => {
                const { label, icon: Icon } = catalogViewChoice[view];
                return (
                  <button
                    key={view}
                    type="button"
                    aria-pressed={catalogView === view}
                    onClick={() => selectCatalogView(view)}
                    className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
                      catalogView === view ? 'border-indigo-600 bg-indigo-50 text-indigo-900' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon aria-hidden="true" className="h-4 w-4" />
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div data-catalog-view={catalogView} className={`grid min-w-0 grid-cols-1 content-start items-start ${
            isListView
              ? 'gap-2'
              : isGalleryView
                ? 'gap-4 2xl:grid-cols-2'
                : chooseSizeAfterScan
                  ? 'gap-4 xl:grid-cols-2'
                  : 'gap-4 sm:grid-cols-2 xl:grid-cols-3'
          } ${chooseSizeAfterScan ? '' : 'max-h-[min(72vh,900px)] overflow-y-auto overscroll-contain pr-1 pb-1'}`}>
            {(scannedSizes ?? filteredProducts).length === 0 ? !scannedProduct && (
              <div className="col-span-full py-12 text-center bg-white rounded-xl border border-dashed border-slate-200 text-slate-500">
                {catalogStatus === 'loading'
                  ? <p role="status" aria-live="polite" className="font-semibold text-slate-700">Cargando inventario…</p>
                  : catalogStatus === 'error'
                    ? <><p role="status" className="font-semibold text-slate-700">No se pudo cargar el catálogo.</p>
                        <button type="button" className="mt-2 font-semibold text-indigo-700 underline" onClick={() => void forceSync()}>Reintentar</button></>
                    : <>
                <p className="text-sm font-semibold text-slate-700">No se encontraron {industry.productLabel.toLowerCase()}s con esos criterios.</p>
                <p className="text-xs text-slate-400 mt-1">Prueba cambiando los filtros o limpiando la búsqueda.</p>
                      </>}
              </div>
            ) : chooseSizeAfterScan ? groupedModels.map(({ key, label, representative, variants }) => {
              const footwear = isFootwearCatalogProduct(representative);
              const photoVariant = variants.find(product => product.imagen || product.foto_diferida);
              return (
                <article key={key} className={`min-w-0 rounded-2xl border border-slate-200 bg-white shadow-sm only:col-span-full ${isListView ? 'p-2.5' : 'p-3.5'}`}>
                  <div className={`flex gap-3 ${isGalleryView ? 'mb-3 flex-col' : 'mb-2 items-center'}`}>
                    <div className={`flex shrink-0 items-center justify-center rounded-xl border border-slate-100 bg-slate-50 p-1.5 ${
                      isListView ? 'h-12 w-12' : isGalleryView ? 'h-64 w-full sm:h-72' : 'h-28 w-28 max-w-[48%] sm:h-36 sm:w-40 xl:h-40 xl:w-44'
                    }`}>
                      <CatalogPhoto src={photoVariant?.imagen} companyId={activeCompanyId} deferredId={photoVariant?.foto_diferida ? photoVariant.id : undefined} alt={label} footwear={footwear} compact={isListView} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] font-bold uppercase text-indigo-600">{representative.marca} {representative.modelo && `· ${representative.modelo}`}</div>
                      <h3 className="break-words text-sm font-bold text-slate-900">{label}</h3>
                    </div>
                  </div>
                  <ul aria-label={footwear ? `Tallas de ${label}` : undefined} className="divide-y divide-slate-100">
                    {variants.map(prod => {
                      const inCart = cart.find(item => item.product.id === prod.id)?.quantity ?? 0;
                      return (
                        <li key={prod.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                          <div className="min-w-0 break-words">
                            <div className="text-sm font-bold text-slate-900">{prod.talla ? `${footwear ? 'Talla' : 'Variante'} ${prod.talla}` : 'Sin talla'}{prod.color && ` · ${prod.color}`}</div>
                            <div className="text-xs text-slate-600">{prod.stock > 0 ? `${prod.stock} disponibles` : 'Agotado'}{prod.sku && ` · ${prod.sku}`}</div>
                          </div>
                          <div className="flex items-center gap-2">
                            <div className="text-right font-mono"><div className="text-sm font-semibold">${prod.precio.toFixed(2)}</div><div className="text-[10px] text-slate-500">{(prod.precio * exchangeRate).toFixed(0)} Bs</div></div>
                            <button type="button" onClick={() => handleAddToCart(prod)} disabled={inCart >= prod.stock}
                              aria-label={`Agregar ${label}${prod.talla ? ` talla ${prod.talla}` : ''}${prod.color ? ` color ${prod.color}` : ''} a la factura`}
                              className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-bold text-white disabled:bg-slate-100 disabled:text-slate-500">
                              {inCart > 0 ? `Agregar (${inCart})` : 'Agregar'}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </article>
              );
            }) : (
              (scannedSizes ?? filteredProducts).map((prod, idx) => {
                const inCart = cart.find((i) => i.product.id === prod.id);
                const isOutOfStock = prod.stock <= 0;
                const isLowStock = prod.stock > 0 && prod.stock <= prod.stock_minimo;

                return (
                  <article
                    key={prod.id ? `pos-prod-${prod.id}-${idx}` : `pos-idx-${idx}`}
                    id={`pos-card-${prod.id || idx}`}
                    className={`group min-w-0 rounded-2xl border bg-white shadow-sm transition-all hover:shadow-md ${
                      isListView ? 'p-2.5 sm:flex sm:items-center sm:justify-between sm:gap-4' : 'p-3.5 sm:p-4'
                    } ${isOutOfStock ? 'border-slate-200' : 'border-slate-200 hover:border-indigo-400'}`}
                  >
                    <div className={isListView ? 'flex min-w-0 items-center gap-3' : ''}>
                      <div className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200/70 bg-slate-50 ${
                        isListView ? 'h-12 w-12 p-0.5' : isGalleryView ? 'mb-3 h-64 w-full p-1 sm:h-72' : 'mb-3 h-36 w-full p-1 sm:h-40'
                      }`}>
                        <CatalogPhoto src={prod.imagen} companyId={activeCompanyId} deferredId={prod.foto_diferida ? prod.id : undefined} alt={prod.nombre} footwear={isFootwear} compact={isListView} />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="break-words text-[10px] font-bold uppercase tracking-wider text-indigo-600">
                          {prod.marca} • {isFootwear
                            ? prod.tipo
                            : prod.categoria && prod.categoria !== 'Calzado'
                              ? prod.categoria
                              : prod.clasificacion_inventario || 'Sin categoría'}
                        </div>
                        <h3 className="mt-0.5 break-words text-sm font-bold text-slate-900">{prod.nombre}</h3>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                          {catalogVariantLabel(prod.talla) && <span>{industry.variantLabel}: {catalogVariantLabel(prod.talla)}</span>}
                          {prod.color && <span>{prod.color}</span>}
                          {prod.sku && <span className="break-all font-mono text-[10px] text-slate-500">{prod.sku}</span>}
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            isOutOfStock ? 'bg-rose-100 text-rose-700' : isLowStock ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'
                          }`}>
                            {isOutOfStock ? 'Agotado' : isLowStock ? `Últimos ${prod.stock}` : `${prod.stock} ${industry.unitLabel}`}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className={`flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 ${isListView ? 'mt-2 pt-1.5 sm:mt-0 sm:shrink-0 sm:border-t-0 sm:pt-0' : 'mt-3 pt-2.5'}`}>
                      <div className="font-mono">
                        <div className={`${isListView ? 'text-sm' : 'text-base'} font-bold text-slate-900`}>
                          ${prod.precio.toFixed(2)}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {(prod.precio * exchangeRate).toFixed(0)} Bs
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleAddToCart(prod)}
                        aria-label={`Agregar ${prod.nombre}${catalogVariantLabel(prod.talla) ? ` · ${catalogVariantLabel(prod.talla)}` : ''} a la factura`}
                        disabled={isOutOfStock || (inCart && inCart.quantity >= prod.stock)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                          isOutOfStock
                            ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                            : inCart && inCart.quantity >= prod.stock
                            ? 'bg-slate-200 text-slate-600'
                            : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs'
                        }`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{inCart ? `(${inCart.quantity}) +` : 'Agregar'}</span>
                      </button>
                    </div>
                  </article>
                );
              })
            )}
          </div>

        </div>

        {/* Facturación & Checkout Panel */}
        <div
          className={`${billingViewMode === 'fullscreen' && cart.length > 0
            ? 'fixed inset-0 z-[100] h-[100dvh] w-screen overflow-y-auto overscroll-contain bg-slate-50 p-2 sm:p-4 lg:p-6 rounded-none'
            : `space-y-4 transition-all duration-200 ${isMakdCompany
                ? 'lg:sticky lg:top-2 lg:self-start lg:min-w-0 lg:max-h-[calc(var(--pos-scrollport-height,100dvh)-2rem)] lg:overflow-y-auto lg:overscroll-y-contain'
                : ''}`} ${
            mobileActiveView === 'catalog' && !(billingViewMode === 'fullscreen' && cart.length > 0) ? 'hidden lg:block' : 'block'
          } ${
            cart.length === 0
              ? 'lg:col-span-4'
              : billingViewMode === 'fullscreen'
              ? 'col-span-12'
              : billingViewMode === 'split'
              ? 'lg:col-span-5 order-1 lg:order-2'
              : 'lg:col-span-5 order-1 lg:order-2'
          }`}
        >
          {cart.length === 0 ? (
            /* Empty State Prompt */
            <div className="bg-white border border-slate-200 rounded-2xl p-8 shadow-xs text-center flex flex-col items-center justify-center min-h-[380px]">
              <div className="w-16 h-16 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 mb-3 shadow-xs">
                <ShoppingBag className="w-8 h-8" />
              </div>
              <h3 className="text-base font-bold text-slate-800">Facturación en Espera</h3>
              <p className="text-xs text-slate-500 max-w-xs mt-1">
                Selecciona cualquier producto del catálogo para abrir la mesa de facturación ampliada y procesar el cobro.
              </p>
              {onNavigateToLayaways && (
                <button
                  type="button"
                  onClick={onNavigateToLayaways}
                  className="mt-4 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 flex items-center gap-1.5 transition cursor-pointer"
                >
                  <BookmarkCheck className="w-4 h-4 text-amber-600" />
                  <span>{isMakdCompany ? 'Ver facturas a crédito' : 'Revisar Apartados de Clientes'}</span>
                </button>
              )}
            </div>
          ) : (
            /* Active Billing Workbench */
            <div className="bg-white border border-slate-200 rounded-2xl p-3.5 sm:p-5 shadow-sm space-y-5 min-w-0">
              
              {/* Top Toolbar: Title, View Switcher & Action buttons */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 pb-4 border-b border-slate-100">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs shrink-0">
                    <Receipt className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="font-bold text-base sm:text-lg text-slate-900 tracking-tight truncate">
                        Mesa de Facturación & Cobro
                      </h2>
                      <span className="px-2.5 py-0.5 rounded-full bg-indigo-100 border border-indigo-200 text-indigo-800 font-bold text-xs whitespace-nowrap shrink-0">
                        {cart.reduce((s, i) => s + i.quantity, 0)} {industry.unitLabel}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                      NEXOSS • Sede no configurada • Tasa Oficial BCV: <span className="font-mono font-bold text-slate-900">{exchangeRate.toFixed(2)} Bs/USD</span>
                    </p>
                  </div>
                </div>

                {/* View Switchers & Action buttons */}
                <div className="flex min-w-0 items-center justify-end gap-1.5 sm:gap-2 flex-wrap">
                  {/* Mobile Back to Catalog Button */}
                  <button
                    type="button"
                    onClick={() => setMobileActiveView('catalog')}
                    className="lg:hidden text-xs text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2.5 py-1.5 rounded-lg font-bold flex items-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>+ Calzados</span>
                  </button>

                  {/* View Mode Switcher Pills on Desktop */}
                  <div className="hidden sm:flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs shrink-0">
                    <button
                      type="button"
                      onClick={() => setBillingViewMode('expanded')}
                      title="Vista Principal Ampliada"
                      className={`px-2.5 py-1 rounded-md font-semibold flex items-center gap-1 transition cursor-pointer whitespace-nowrap ${
                        billingViewMode === 'expanded'
                          ? 'bg-white text-indigo-700 shadow-2xs font-bold'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Columns className="w-3 h-3" />
                      <span>Ampliada</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBillingViewMode('split')}
                      title="Vista Dividida (50/50)"
                      className={`px-2.5 py-1 rounded-md font-semibold flex items-center gap-1 transition cursor-pointer whitespace-nowrap ${
                        billingViewMode === 'split'
                          ? 'bg-white text-indigo-700 shadow-2xs font-bold'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <LayoutGrid className="w-3 h-3" />
                      <span>Dividida</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBillingViewMode('fullscreen')}
                      title="Abrir facturación en toda la pantalla"
                      className={`px-2.5 py-1 rounded-md font-semibold flex items-center gap-1 transition cursor-pointer whitespace-nowrap ${
                        billingViewMode === 'fullscreen'
                          ? 'bg-white text-indigo-700 shadow-2xs font-bold'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Maximize2 className="w-3 h-3" />
                      <span>Todo pantalla</span>
                    </button>
                  </div>

                  {billingViewMode !== 'fullscreen' && (
                    <button
                      type="button"
                      onClick={() => { setBillingViewMode('fullscreen'); setMobileActiveView('billing'); }}
                      className="text-xs sm:text-sm text-white bg-indigo-600 hover:bg-indigo-700 px-3 py-2 rounded-xl font-black flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shadow-sm"
                      title="Continuar al paso de pago y facturación"
                    >
                      <ArrowRight className="w-4 h-4" />
                      <span>Proceder al pago</span>
                    </button>
                  )}

                  {billingViewMode === 'fullscreen' && (
                    <button
                      type="button"
                      onClick={() => setBillingViewMode('expanded')}
                      className="text-xs text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2.5 py-1.5 rounded-lg font-bold flex items-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0"
                      title="Volver al catálogo para agregar más productos"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Volver a productos</span>
                    </button>
                  )}

                  {onNavigateToLayaways && (
                    <button
                      type="button"
                      onClick={onNavigateToLayaways}
                      className="text-xs text-amber-800 hover:text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2.5 py-1.5 rounded-lg font-bold flex items-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0"
                      title="Ver o gestionar apartados de clientes"
                    >
                      <BookmarkCheck className="w-3.5 h-3.5 text-amber-600" />
                      <span className="hidden sm:inline">Apartados</span>
                    </button>
                  )}

                  <button type="button" onClick={parkSale} disabled={!canEditHeld||isFinalizing} className="text-xs font-bold text-indigo-700 border border-indigo-200 bg-indigo-50 px-3 py-2 rounded-xl flex items-center gap-1 disabled:opacity-40">
                    <Clock className="w-4 h-4"/> Poner en espera
                  </button>
                  {heldError&&<span role="alert" className="text-xs text-rose-700">{heldError}</span>}
                  <button
                    type="button"
                    onClick={handleClearCart}
                    className="text-xs text-rose-700 hover:text-rose-800 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-2.5 py-1.5 rounded-lg flex items-center gap-1 font-bold transition cursor-pointer whitespace-nowrap shrink-0"
                    title="Vaciar carrito actual"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Vaciar</span>
                  </button>
                </div>
              </div>

              {/* Multi-Column Billing Workbench Layout */}
              <div className={`grid gap-6 ${
                billingViewMode === 'split'
                  ? 'grid-cols-1'
                  : 'grid-cols-1 2xl:grid-cols-12 items-start'
              }`}>
                
                {/* Left Section: Productos a Facturar & Descuentos */}
                <div className={`${billingViewMode === 'split' ? 'space-y-4' : '2xl:col-span-7 space-y-4'}`}>
                  
                  <div className="flex items-center justify-between text-xs sm:text-sm font-black text-slate-800 uppercase tracking-wider pb-1.5 border-b border-slate-200">
                    <span className="flex items-center gap-2">
                      <ShoppingBag className="w-4 h-4 text-indigo-600" />
                      <span>Productos a Facturar ({cart.length})</span>
                    </span>
                    <span className="text-slate-500 font-semibold lowercase">precios en USD y Bs</span>
                  </div>

                  {/* Cart Items List */}
                  <div className="max-h-[520px] overflow-y-auto divide-y divide-slate-100 pr-1">
                    {cart.map((item, idx) => {
                      const unitPrice = item.customPrice !== undefined ? item.customPrice : item.product.precio;
                      const unitCost = item.customCost !== undefined ? item.customCost : item.product.costo;
                      const isPriceModified = item.customPrice !== undefined && Math.abs(item.customPrice - item.product.precio) > 0.001;
                      const isCostModified = item.customCost !== undefined && Math.abs(item.customCost - item.product.costo) > 0.001;
                      const isEditing = editingPricingId === item.product.id;
                      const marginPercent = unitPrice > 0 ? ((unitPrice - unitCost) / unitPrice) * 100 : 0;

                      return (
                        <div key={item.product.id ? `cart-item-${item.product.id}-${idx}` : `cart-item-${idx}`} className="py-4 space-y-3">
                          <div className="flex items-start sm:items-center justify-between gap-3">
                            
                            {/* Product Thumbnail & Details */}
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 shrink-0 flex items-center justify-center shadow-2xs">
                                {item.product.imagen ? (
                                  <img
                                    src={item.product.imagen}
                                    alt={item.product.nombre}
                                    className="w-full h-full object-cover"
                                    referrerPolicy="no-referrer"
                                  />
                                ) : (
                                  <span className="text-2xl">👟</span>
                                )}
                              </div>

                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[11px] font-bold text-indigo-600 uppercase tracking-wider">
                                    {item.product.marca}
                                  </span>
                                  {item.product.es_original !== undefined && (
                                    <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold uppercase tracking-wider ${
                                      item.product.es_original
                                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                        : 'bg-indigo-100 text-indigo-800 border border-indigo-300'
                                    }`}>
                                      {item.product.es_original ? 'Original' : 'Réplica'}
                                    </span>
                                  )}
                                  {(isPriceModified || isCostModified) && (
                                    <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                                      Modificado
                                    </span>
                                  )}
                                </div>

                                <h4 className="font-bold text-sm sm:text-base text-slate-900 leading-snug line-clamp-2">
                                  {item.product.nombre}
                                </h4>

                                <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
                                  <span className="px-2 py-0.5 rounded-md font-bold bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs shadow-2xs">
                                    {industry.variantLabel}: {item.product.talla}
                                  </span>
                                  <span className="font-mono text-slate-900 font-bold text-xs sm:text-sm">
                                    ${unitPrice.toFixed(2)} c/u
                                  </span>
                                  <span className="text-xs text-slate-500 font-mono">
                                    (~{(unitPrice * effectiveExchangeRate).toFixed(2)} Bs)
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setEditingPricingId(isEditing ? null : item.product.id)}
                                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 underline flex items-center gap-1 cursor-pointer"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                    <span>{isEditing ? 'Cerrar' : 'Ajustar'}</span>
                                  </button>
                                </div>
                              </div>
                            </div>

                            {/* Quantity Controls & Line Total */}
                            <div className="flex flex-col sm:flex-row items-end sm:items-center gap-2.5 shrink-0">
                              {/* Quantity Stepper */}
                              <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-xl border border-slate-200 shadow-2xs">
                                <button
                                  type="button"
                                  onClick={() => handleUpdateQuantity(item.product.id, -1)}
                                  className="w-7 h-7 sm:w-8 sm:h-8 flex items-center justify-center bg-white hover:bg-slate-200 text-slate-800 rounded-lg shadow-2xs cursor-pointer transition font-bold"
                                  title="Disminuir"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                                <span className="font-mono text-sm sm:text-base font-bold text-slate-900 w-7 text-center">
                                  {item.quantity}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleUpdateQuantity(item.product.id, 1)}
                                  disabled={item.quantity >= item.product.stock}
                                  className="w-7 h-7 sm:w-8 sm:h-8 flex items-center justify-center bg-white hover:bg-slate-200 text-slate-800 rounded-lg shadow-2xs disabled:opacity-30 cursor-pointer transition font-bold"
                                  title="Aumentar"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              {/* Line Total */}
                              <div className="text-right min-w-[80px]">
                                <div className="text-base sm:text-xl font-bold text-indigo-700 font-mono tracking-tight">
                                  ${(unitPrice * item.quantity).toFixed(2)}
                                </div>
                                <div className="text-[11px] font-semibold text-slate-600 font-mono">
                                  {((unitPrice * item.quantity) * effectiveExchangeRate).toFixed(0)} Bs
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveFromCart(item.product.id)}
                                  className="mt-1 px-2 py-0.5 rounded-md bg-rose-50 hover:bg-rose-100 text-rose-600 font-semibold text-xs cursor-pointer transition inline-flex items-center gap-1 ml-auto"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Quitar</span>
                                </button>
                              </div>
                            </div>

                          </div>

                          {/* Expandable Price & Cost Editor */}
                          {isEditing && (
                            <div className="p-3 bg-slate-50 border border-indigo-200 rounded-xl space-y-2.5 text-xs animate-in fade-in duration-150">
                              <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                                <span className="flex items-center gap-1.5 text-indigo-700">
                                  <Edit3 className="w-4 h-4" /> Modificar Montos para esta Facturación
                                </span>
                                <span className="text-[10px] font-mono text-slate-500">
                                  BCV: {exchangeRate.toFixed(2)} Bs/$
                                </span>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                {/* Precio de Venta Unitario */}
                                <div>
                                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                    Precio Venta Unitario ($ USD):
                                  </label>
                                  <div className="relative">
                                    <span className="absolute inset-y-0 left-2.5 flex items-center text-slate-400 text-xs font-bold">
                                      $
                                    </span>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      value={unitPrice}
                                      onChange={(e) => {
                                        const val = parseFloat(e.target.value);
                                        handleUpdateItemPrice(item.product.id, isNaN(val) ? 0 : val);
                                      }}
                                      className="w-full pl-6 pr-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                                    />
                                  </div>
                                  <span className="text-[10px] text-slate-500 block mt-1 font-mono">
                                    (~{(unitPrice * exchangeRate).toFixed(2)} Bs) • Catálogo: ${item.product.precio.toFixed(2)}
                                  </span>
                                </div>

                                {/* Costo del Producto Unitario */}
                                <div>
                                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                    Costo de Producto ($ USD):
                                  </label>
                                  <div className="relative">
                                    <span className="absolute inset-y-0 left-2.5 flex items-center text-slate-400 text-xs font-bold">
                                      $
                                    </span>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      value={unitCost}
                                      onChange={(e) => {
                                        const val = parseFloat(e.target.value);
                                        handleUpdateItemCost(item.product.id, isNaN(val) ? 0 : val);
                                      }}
                                      className="w-full pl-6 pr-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                                    />
                                  </div>
                                  <span className="text-[10px] text-slate-500 block mt-1 font-mono">
                                    Margen: {marginPercent >= 0 ? `+${marginPercent.toFixed(1)}%` : `${marginPercent.toFixed(1)}%`} • Catálogo: ${item.product.costo.toFixed(2)}
                                  </span>
                                </div>
                              </div>

                              {unitPrice < unitCost && (
                                <div className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2 flex items-center gap-1.5 font-semibold">
                                  <AlertCircle className="w-4 h-4 shrink-0" />
                                  <span>¡Atención! El precio de venta está por debajo del costo de reposición.</span>
                                </div>
                              )}

                              <div className="flex items-center justify-between pt-1 border-t border-slate-200 text-xs">
                                <button
                                  type="button"
                                  onClick={() => handleResetItemPricing(item.product.id)}
                                  className="text-slate-500 hover:text-slate-800 font-semibold flex items-center gap-1 cursor-pointer"
                                >
                                  <RotateCcw className="w-3 h-3" /> Restablecer valores de catálogo
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingPricingId(null)}
                                  className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-lg cursor-pointer"
                                >
                                  Listo
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Discounts & IVA Box */}
                  <div className="p-4 sm:p-5 bg-slate-50 rounded-2xl border border-slate-200 space-y-3.5 shadow-2xs">
                    <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs sm:text-sm">
                      <span className="text-slate-800 font-black flex items-center gap-1.5 uppercase tracking-wide">
                        <Percent className="w-4 h-4 text-indigo-600" /> Descuento Comercial:
                      </span>
                      <div className="flex items-center gap-1.5">
                        {[
                          { label: '0%', val: 0 },
                          { label: '5%', val: 5 },
                          { label: '10%', val: 10 },
                          { label: '15%', val: 15 },
                        ].map((d) => (
                          <button
                            key={d.label}
                            type="button"
                            onClick={() => {
                              if (d.val === 0) {
                                setDiscountType('none');
                                setDiscountValue(0);
                              } else {
                                setDiscountType('percent');
                                setDiscountValue(d.val);
                              }
                            }}
                            className={`px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-xl text-xs sm:text-sm font-black cursor-pointer transition ${
                              (d.val === 0 && discountType === 'none') || (discountType === 'percent' && discountValue === d.val)
                                ? 'bg-indigo-600 text-white shadow-2xs'
                                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            {d.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* IVA (16% SENIAT) */}
                    <div className="pt-2.5 border-t border-slate-200 text-xs sm:text-sm space-y-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <span className="text-slate-800 font-black block">IVA (16% SENIAT):</span>
                          <span className="text-xs text-slate-500">Puedes incluir el IVA dentro del precio de venta.</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setApplyIva(!applyIva)}
                          className={`px-3 py-2 rounded-xl text-xs font-black cursor-pointer transition ${
                            applyIva ? 'bg-indigo-600 text-white shadow-2xs' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {applyIva ? 'IVA 16% activo' : 'Sin IVA'}
                        </button>
                      </div>
                      {applyIva && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button type="button" onClick={() => setIvaIncluded(true)} className={`text-left p-2.5 rounded-xl border font-bold ${ivaIncluded ? 'border-indigo-500 bg-indigo-50 text-indigo-800' : 'border-slate-200 bg-white text-slate-600'}`}>
                            <span className="block">✓ IVA incluido</span>
                            <span className="text-[10px] font-medium">El precio ya contiene el 16%</span>
                          </button>
                          <button type="button" onClick={() => setIvaIncluded(false)} className={`text-left p-2.5 rounded-xl border font-bold ${!ivaIncluded ? 'border-indigo-500 bg-indigo-50 text-indigo-800' : 'border-slate-200 bg-white text-slate-600'}`}>
                            <span className="block">IVA adicional</span>
                            <span className="text-[10px] font-medium">Se suma 16% al precio</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                </div>

                {/* Right Section: Customer Info (Razón Social en una sola línea), Payment & Big Totals */}
                <div className={`${billingViewMode === 'split' ? 'space-y-5 pt-4 border-t border-slate-200' : '2xl:col-span-5 space-y-5 bg-slate-50/70 p-4 sm:p-6 rounded-3xl border border-slate-200 min-w-0'}`}>
                  
                  {/* Customer Information (Razón Social en una sola línea) */}
                  <div className="space-y-3.5">
                    <div className="text-xs sm:text-sm font-black uppercase tracking-wider text-slate-800 flex items-center gap-2 pb-1.5 border-b border-slate-200">
                      <User className="w-4 h-4 text-indigo-600" />
                      <span>Datos del Comprador / Facturación</span>
                    </div>

                    {/* Razón social o nombre completo en un solo campo */}
                    <div className="w-full min-w-0">
                      <label className="text-xs sm:text-sm font-black text-slate-800 uppercase tracking-wide block mb-1.5">
                        Razón social / Nombre completo
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                        <input
                          type="text"
                          id="pos-customer-razon-social"
                          value={customerName}
                          onChange={(e) => {
                            setCustomerName(e.target.value);
                            applyCustomerSuggestion(e.target.value);
                          }}
                          onFocus={() => void loadCustomerContacts()}
                          onBlur={() => void saveCustomerContact()}
                          list="pos-customer-directory"
                          placeholder="Nombre y apellido o razón social"
                          className="w-full min-w-0 pl-10 pr-3.5 py-2.5 sm:py-3 bg-white border border-slate-300 rounded-xl text-sm sm:text-base font-bold text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-600 focus:ring-2 focus:ring-indigo-500/20 shadow-2xs"
                        />
                        <datalist id="pos-customer-directory">
                          {customerContacts.map((contact, index) => (
                            <option key={contact.documento || index} value={[contact.nombre, contact.apellido].filter(Boolean).join(' ')} label={[contact.documento, contact.trade_name].filter(Boolean).join(' · ')} />
                          ))}
                        </datalist>
                      </div>
                    </div>

                    {/* Cédula/RIF y WhatsApp/Teléfono en 2 columnas */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-xs font-black text-slate-700 uppercase tracking-wide block mb-1">
                          Cédula / RIF
                        </label>
                        <input
                          type="text"
                          id="pos-customer-rif"
                          value={customerRif}
                          onChange={(e) => setCustomerRif(e.target.value)}
                          onBlur={async () => { const found = await lookupCustomerByDocument(); if (!found) await saveCustomerContact(); }}
                          placeholder="V-12345678 / J-12345678-9"
                          className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-600 focus:ring-2 focus:ring-indigo-500/20 font-mono font-bold shadow-2xs"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-black text-slate-700 uppercase tracking-wide block mb-1">
                          WhatsApp / Teléfono
                        </label>
                        <input
                          type="text"
                          id="pos-customer-phone"
                          value={customerPhone}
                          onChange={(e) => setCustomerPhone(e.target.value)}
                          onBlur={() => void saveCustomerContact()}
                          placeholder="0414-1234567"
                          className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-600 focus:ring-2 focus:ring-indigo-500/20 font-mono font-bold shadow-2xs"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-xs font-black text-slate-700 uppercase tracking-wide block mb-1">Correo electrónico del cliente</label>
                        <input type="email" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} onBlur={() => void saveCustomerContact()} placeholder="cliente@correo.com" className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-600 focus:ring-2 focus:ring-indigo-500/20" />
                      </div>
                      <div>
                        <label className="text-xs font-black text-slate-700 uppercase tracking-wide block mb-1">Dirección del cliente</label>
                        <input type="text" value={customerAddress} onChange={(e) => setCustomerAddress(e.target.value)} placeholder="Dirección fiscal o comercial del cliente" className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-600 focus:ring-2 focus:ring-indigo-500/20" />
                      </div>
                      {isMacizoNatural && (
                        <div>
                          <label className="text-xs font-black text-slate-700 uppercase tracking-wide block mb-1">Orden de entrega</label>
                          <input type="text" value={deliveryOrder} onChange={(e) => setDeliveryOrder(e.target.value)} placeholder="N.º de orden (opcional)" className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-600 focus:ring-2 focus:ring-indigo-500/20" />
                        </div>
                      )}
                    </div>


                    {applyIva&&ivaUsd>0&&<VatAgentPreference companyId={activeCompanyId} customerRif={customerRif} />}

                    {customerContactStatus && <p role="status" aria-live="polite" className={`text-xs font-semibold ${customerContactStatus.startsWith('Cliente guardado') ? 'text-emerald-700' : customerContactStatus === 'Guardando cliente…' ? 'text-slate-500' : 'text-rose-600'}`}>{customerContactStatus}</p>}

                    {/* Número de Factura */}
                    <div className="pt-2.5 border-t border-slate-200 mb-3">
                      <label className="text-xs font-black text-slate-700 uppercase tracking-wider block mb-1.5">
                        <span className="flex items-center gap-1.5"><Receipt className="w-4 h-4 text-indigo-600" /> Número de Factura</span>
                      </label>
                      <input
                        type="text"
                        value={invoiceNumber}
                        aria-label="Número de factura"
                        readOnly
                        placeholder="Se asigna al facturar"
                        className="w-full px-3 py-2 bg-white border border-indigo-200 rounded-xl text-slate-900 font-mono font-black focus:outline-none focus:border-indigo-600 focus:ring-2 focus:ring-indigo-500/20"
                      />
                      {invoiceNumber && <button type="button" disabled={isFinalizing}
                        onClick={() => void releaseInvoiceNumber()} className="text-xs text-slate-600 mt-1 font-bold">
                        Liberar número sin emitir
                      </button>}
                      <p role="status" className="text-xs text-slate-600 mt-1">
                        {invoiceNumber ? 'Esta venta conserva una reserva anterior. Verifica el número con Cashea antes de emitir o liberarlo.'
                          : 'El número aparece en el comprobante al guardar. Si usas Cashea, cópialo de la factura emitida.'}
                      </p>
                      {invoiceRecovery && <button type="button" disabled={isFinalizing}
                        onClick={() => void recoverInvoiceNumber()} className="text-xs text-amber-800 mt-1 font-bold">
                        Recuperar número de otra caja
                      </button>}
                      {invoiceNumberError && <p role="alert" className="text-xs text-amber-700 mt-1">{invoiceNumberError}</p>}
                    </div>

                    {/* Fecha de Emisión Factura */}
                    <div className="pt-2.5 border-t border-slate-200">
                      <div className="flex items-center justify-between text-xs font-black uppercase tracking-wider text-slate-700 mb-1.5">
                        <span className="flex items-center gap-1.5">
                          <Calendar className="w-4 h-4 text-indigo-600" /> Fecha de Emisión Factura
                        </span>
                        {invoiceDate !== new Date().toISOString().split('T')[0] ? (
                          <span className="text-amber-800 bg-amber-50 border border-amber-200 font-black px-2 py-0.5 rounded-md text-[10px] flex items-center gap-1">
                            ⚠️ Fecha anterior
                          </span>
                        ) : (
                          <span className="text-emerald-700 bg-emerald-50 font-black px-2 py-0.5 rounded-md text-[10px]">
                            Hoy
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="date"
                          id="invoice-date-picker"
                          value={invoiceDate}
                          max={new Date().toISOString().split('T')[0]}
                          onChange={(e) => {
                            const newDate = e.target.value;
                            setInvoiceDate(newDate);
                            if (!isCustomSaleRate) {
                              setCustomSaleRate(getExchangeRateForDate(newDate).toString());
                            }
                          }}
                          className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:border-indigo-600 focus:ring-2 focus:ring-indigo-500/20 font-mono font-bold cursor-pointer shadow-2xs"
                        />
                        {invoiceDate !== new Date().toISOString().split('T')[0] && (
                          <button
                            type="button"
                            onClick={() => {
                              const today = new Date().toISOString().split('T')[0];
                              setInvoiceDate(today);
                              if (!isCustomSaleRate) {
                                setCustomSaleRate(getExchangeRateForDate(today).toString());
                              }
                            }}
                            className="text-xs text-indigo-600 hover:text-indigo-800 font-bold whitespace-nowrap underline cursor-pointer"
                          >
                            Hoy
                          </button>
                        )}
                      </div>

                      {/* Tasa aplicada a esta venta */}
                      <div className="mt-2.5 p-3 bg-indigo-50/80 rounded-xl border border-indigo-100 flex items-center justify-between gap-2.5">
                        <div className="text-xs sm:text-sm text-slate-800 min-w-0">
                          <span className="font-black block truncate">
                            Tasa de la Venta ({invoiceDate !== todayIso ? `Día ${invoiceDate}` : 'Hoy'}):
                          </span>
                          <span className="text-xs text-slate-500">
                            {invoiceDate !== todayIso
                              ? 'Bs calculados con la tasa de esa fecha'
                              : 'Tasa oficial del día'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <input
                            type="number"
                            step="0.01"
                            value={isCustomSaleRate ? customSaleRate : effectiveExchangeRate.toFixed(2)}
                            onChange={(e) => {
                              setCustomSaleRate(e.target.value);
                              setIsCustomSaleRate(true);
                            }}
                            className="w-24 px-2 py-1.5 text-sm font-mono font-black bg-white border border-slate-300 rounded-lg text-right focus:border-indigo-600 shadow-2xs"
                          />
                          <span className="text-xs font-mono text-slate-600 font-bold">Bs/$</span>
                          {isCustomSaleRate && (
                            <button
                              type="button"
                              onClick={() => {
                                setIsCustomSaleRate(false);
                                setCustomSaleRate('');
                              }}
                              className="text-xs text-indigo-600 hover:text-indigo-800 underline font-bold cursor-pointer"
                            >
                              Reset
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Payment Method Selector */}
                  <div className="pt-3 border-t border-slate-200 space-y-2.5">
                    <div>
                      <span className="text-xs sm:text-sm font-black text-slate-800 uppercase tracking-wide block mb-2">Forma de pago</span>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setPaymentCondition('contado')}
                          aria-pressed={paymentCondition === 'contado'}
                          className={`p-3 rounded-xl border text-sm font-black transition cursor-pointer ${paymentCondition === 'contado' ? 'bg-indigo-50 border-indigo-600 text-indigo-900 ring-2 ring-indigo-500/20' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}`}
                        >
                          Contado
                        </button>
                        <button
                          type="button"
                          onClick={() => { if (bdvVerifiedPayment) { alert('Quita el pago verificado antes de cambiar a crédito.'); return; } setPaymentCondition('credito'); setIsMixedPaymentOpen(false); setMixedPayments([]); setTransfer(emptySaleTransfer); setMixedTransferOpen(false); setTransferAmount(''); }}
                          aria-pressed={paymentCondition === 'credito'}
                          className={`p-3 rounded-xl border text-sm font-black transition cursor-pointer ${paymentCondition === 'credito' ? 'bg-amber-50 border-amber-500 text-amber-900 ring-2 ring-amber-500/20' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}`}
                        >
                          Crédito
                        </button>
                      </div>
                    </div>
                    {paymentCondition === 'credito' && (
                      <div className="p-3 rounded-xl border border-amber-200 bg-amber-50 text-xs sm:text-sm text-amber-900">
                        <strong>Venta a crédito:</strong> no se registra cobro ni movimiento de caja al facturar. El importe queda pendiente de pago del cliente.
                        {allowShortCredit && <label className="mt-2 flex flex-wrap items-center gap-2 font-semibold">
                          Plazo desde la entrega
                          <select aria-label="Plazo desde la entrega" value={creditDays} onChange={(event) => setCreditDays(event.target.value === '7' ? 7 : 15)} className="rounded border border-amber-300 bg-white px-2 py-1">
                            <option value={15}>15 días</option>
                            <option value={7}>7 días</option>
                          </select>
                        </label>}
                      </div>
                    )}
                    <div className={paymentCondition === 'credito' ? 'hidden' : ''}>
                    <div className="flex items-center justify-between">
                      <span className="text-xs sm:text-sm font-black text-slate-800 uppercase tracking-wide">Método de Pago</span>
                      <button
                        type="button"
                        onClick={() => { if (bdvVerifiedPayment) { alert('Quita el pago verificado antes de salir del cobro mixto.'); return; } setIsMixedPaymentOpen(!isMixedPaymentOpen); setTransfer(emptySaleTransfer); setMixedTransferOpen(false); setTransferAmount(''); }}
                        className="text-xs sm:text-sm text-indigo-600 hover:text-indigo-700 font-bold underline cursor-pointer"
                      >
                        {isMixedPaymentOpen ? 'Volver a Pago Único' : 'Dividir Pago Mixto'}
                      </button>
                    </div>

                    {paymentProcessError && <p className="text-xs text-amber-800" role="alert">{paymentProcessError} Los cobros especiales permanecen ocultos. <button type="button" className="underline" onClick={retryPaymentProcesses}>Reintentar</button></p>}
                    {!isMixedPaymentOpen ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {paymentAccounts.map((acc, idx) => (
                          <button
                            key={acc.id ? `acc-${acc.id}-${idx}` : `acc-${acc.nombre}-${idx}`}
                            type="button"
                            onClick={() => { if (singlePaymentAccount !== acc.nombre) setSingleVoucher(''); setSinglePaymentAccount(acc.nombre); }}
                            className={`p-3 rounded-xl text-left border transition text-xs sm:text-sm flex items-center justify-between cursor-pointer ${
                              singlePaymentAccount === acc.nombre
                                ? 'bg-indigo-50 border-indigo-600 text-indigo-900 font-black ring-2 ring-indigo-500/20 shadow-2xs'
                                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 font-bold'
                            }`}
                          >
                            <span className="truncate">{acc.nombre}</span>
                            <span className="text-xs text-slate-400 font-mono shrink-0 ml-1.5 font-bold">({acc.moneda})</span>
                          </button>
                        ))}
                        <button type="button" aria-pressed={singlePaymentAccount === BANK_TRANSFER}
                          className={`rounded-xl border p-3 text-left text-xs font-bold ${singlePaymentAccount === BANK_TRANSFER ? 'border-indigo-600 bg-indigo-50 text-indigo-900' : 'border-slate-200 text-slate-700'}`}
                          onClick={() => { setTransfer(emptySaleTransfer); setSingleVoucher(''); setSinglePaymentAccount(BANK_TRANSFER); }}>
                          {BANK_TRANSFER}
                        </button>
                        {isPointOfSaleAccount(singlePaymentAccount) && <VoucherReferenceInput value={singleVoucher} onChange={setSingleVoucher} />}
                        {singlePaymentAccount === BANK_TRANSFER && <div className="sm:col-span-2">
                          <SaleBankTransferFields value={transfer} onChange={setTransfer} banks={transferBanks} />
                        </div>}
                      </div>
                    ) : (
                      <div className="bg-white p-3.5 rounded-2xl border border-slate-200 space-y-2.5 text-xs sm:text-sm">
                        <div className="text-xs sm:text-sm text-slate-800 font-black">
                          Cobro Multimoneda Combinado:
                        </div>

                        {appliedCasheaPayments.length > 0 && (
                          <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 space-y-1.5 text-xs sm:text-sm">
                            <div className="font-black text-amber-900">CASHEA — Resumen de facturación</div>
                            <div className="flex justify-between font-bold text-slate-700">
                              <span>Pago inicial:</span>
                              <span>${appliedInitialUsd.toFixed(2)} USD</span>
                            </div>
                            <div className="flex justify-between font-bold text-slate-700">
                              <span>Financiamiento Cashea:</span>
                              <span>${appliedCasheaUsd.toFixed(2)} USD</span>
                            </div>
                            <div className="text-[11px] text-amber-800 font-semibold">
                              El saldo de Cashea queda pendiente de liquidación.
                            </div>
                          </div>
                        )}

                        {/* List of current mixed payments */}
                        {mixedPayments.map((pay, idx) => (

                          <div
                            key={pay.id ? `mixed-pay-${pay.id}-${idx}` : `mixed-pay-${idx}`}
                            className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl border border-slate-200 text-xs sm:text-sm"
                          >
                            <div>
                              <span className="font-bold text-slate-900">{salePaymentLabel(pay)}:</span>{' '}
                              {pay.bdvApprovalCode && <span className="mr-2 text-emerald-700">Verificado · Ref. {pay.referencia}</span>}
                              {pay.referencia_pos && <span className="mr-2 text-slate-600">Ref. {pay.referencia_pos}</span>}
                              <span className="font-mono text-indigo-700 font-black">
                                {pay.moneda === 'Bs' ? `${pay.monto.toFixed(2)} Bs` : `$${pay.monto.toFixed(2)}`}
                              </span>
                              <span className="text-xs text-slate-500 ml-1.5">
                                (~${pay.monto_equivalente_usd.toFixed(2)})
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRemoveMixedPayment(pay.id)}
                              className="text-rose-600 hover:text-rose-700 text-xs font-black cursor-pointer px-2 py-0.5"
                            >
                              Quitar
                            </button>
                          </div>
                        ))}

                        {/* Add payment line */}
                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                          <select
                            id="mixed-pay-account"
                            value={selectedMixedAccount}
                            onChange={event => { setMixedAccount(event.target.value); setMixedVoucher(''); }}
                            className="flex-1 min-w-[130px] px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs sm:text-sm text-slate-800 font-semibold"
                          >
                            {paymentAccounts.map((a, idx) => (
                              <option key={a.id ? `opt-acc-${a.id}-${idx}` : `opt-acc-${a.nombre}-${idx}`} value={a.nombre}>
                                {a.nombre} ({a.moneda})
                              </option>
                            ))}
                          </select>
                          <input
                            id="mixed-pay-amount"
                            type="number"
                            step="0.01"
                            placeholder="Monto"
                            className="w-full sm:w-28 px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs sm:text-sm text-slate-900 font-mono font-bold"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const selAcc = selectedMixedAccount;
                              const amt = parseFloat((document.getElementById('mixed-pay-amount') as HTMLInputElement).value);
                              if (amt > 0) {
                                const voucher = isPointOfSaleAccount(selAcc) ? normalizePointOfSaleReference(mixedVoucher) : null;
                                if (isPointOfSaleAccount(selAcc) && !voucher) { alert('Ingresa la referencia válida del voucher del punto de venta.'); return; }
                                handleAddMixedPayment(selAcc, amt, undefined, voucher || undefined);
                                setMixedVoucher('');
                                (document.getElementById('mixed-pay-amount') as HTMLInputElement).value = '';
                              }
                            }}
                            className="w-full sm:w-auto px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-black rounded-xl text-xs sm:text-sm cursor-pointer shadow-xs shrink-0 flex items-center justify-center gap-1"
                          >
                            <span>+ Cobrar</span>
                          </button>
                        </div>

                        {isPointOfSaleAccount(selectedMixedAccount) && <VoucherReferenceInput value={mixedVoucher} onChange={setMixedVoucher} />}

                        <button type="button" aria-expanded={mixedTransferOpen}
                          className="font-bold text-indigo-700 underline"
                          onClick={() => { if (!mixedTransferOpen) {setTransfer(emptySaleTransfer);setTransferAmount('');} setMixedTransferOpen(!mixedTransferOpen); }}>
                          {mixedTransferOpen ? 'Cerrar transferencia' : '+ Agregar transferencia bancaria'}
                        </button>
                        {mixedTransferOpen && <div className="space-y-2">
                          <SaleBankTransferFields value={transfer} onChange={setTransfer} banks={transferBanks} />
                          <div className="flex flex-wrap items-end gap-2">
                            <label className="grid gap-1 font-bold">Monto ({transfer.currency})
                              <input type="number" min="0.01" step="0.01" value={transferAmount}
                                className="rounded-lg border border-slate-300 px-2 py-1.5" onChange={e => setTransferAmount(e.target.value)} />
                            </label>
                            <button type="button" className="rounded-lg bg-indigo-700 px-3 py-2 font-bold text-white"
                              onClick={() => {
                                const payment = buildSaleTransfer(`pay-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, transfer, Number(transferAmount), effectiveExchangeRate);
                                if (!payment) { alert('Verifica banco receptor, referencia, monto y tasa.'); return; }
                                if (payment.monto_equivalente_usd > remainingToPayUsd + 0.01) { alert('La transferencia supera el saldo de la factura.'); return; }
                                const key = (bank: string, ref: string) => bank.trim().toLowerCase() + ':' + ref.toUpperCase().replace(/\s/g, '');
                                if (mixedPayments.some(p => p.cuenta === BANK_TRANSFER && key(p.banco_receptor || '', p.referencia || '') === key(transfer.bank, transfer.reference))) {
                                  alert('La referencia ya está en esta factura.'); return;
                                }
                                setMixedPayments(prev => [...prev, payment]); setTransfer(emptySaleTransfer);setTransferAmount('');setMixedTransferOpen(false);
                              }}>Añadir al pago mixto</button>
                          </div>
                        </div>}
                        <div className="pt-2 flex justify-between text-xs sm:text-sm font-mono border-t border-slate-200">
                          <span className="text-slate-600 font-bold">Cubierto: ${totalPaidUsd.toFixed(2)}</span>
                          <span className={remainingToPayUsd > 0.05 ? 'text-amber-600 font-black' : 'text-emerald-600 font-black'}>
                            Restante: ${remainingToPayUsd.toFixed(2)}
                          </span>
                        </div>
                      </div>
                    )}
                    </div>

                    {/* Single Payment Cashea Warning */}
                    {casheaEnabled && paymentCondition === 'contado' && !isMixedPaymentOpen && singlePaymentAccount === 'Cashea' && (
                      <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-2xl space-y-1.5 text-xs text-amber-900">
                        <div className="flex items-center gap-2 font-black text-sm">
                          <Clock className="w-4 h-4 text-amber-600" />
                          <span>Venta 100% Financiada con Cashea</span>
                        </div>
                        <p className="text-xs text-amber-800 leading-relaxed">
                          El monto de <strong>${totalUsd.toFixed(2)} USD</strong> ({totalBs.toLocaleString('es-VE', { minimumFractionDigits: 2 })} Bs) no sumará en positivo a tu caja hoy; quedará como <strong>pendiente por conciliar en banco</strong> hasta que Cashea liquide los fondos.
                        </p>
                      </div>
                    )}

                    {/* Asistente Plan Cashea: Inicial (Punto/Pago Móvil) + Saldo Cashea */}
                    {casheaEnabled && paymentCondition === 'contado' && <div className="bg-amber-50/70 border border-amber-200 p-3.5 rounded-2xl space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded-md bg-amber-500 text-white font-black text-xs uppercase">
                            Cashea
                          </span>
                          <span className="text-xs sm:text-sm font-black text-slate-800">
                            ¿Cobro con Inicial + Cuotas?
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setIsCasheaSplitOpen(!isCasheaSplitOpen)}
                          className="text-xs sm:text-sm text-amber-800 hover:text-amber-950 font-black underline cursor-pointer"
                        >
                          {isCasheaSplitOpen ? 'Cerrar' : 'Configurar Inicial'}
                        </button>
                      </div>

                      {isCasheaSplitOpen && (
                        <div className="pt-2.5 border-t border-amber-200/80 space-y-2.5">
                          <p className="text-xs text-slate-600">
                            Divide automáticamente la venta para que la <strong>Inicial entre en positivo a tu caja hoy</strong> y el saldo quede para conciliar en banco.
                          </p>

                          <div>
                            <label className="text-xs font-black text-slate-700 block mb-1">Modalidad de cuotas Cashea:</label>
                            <div className="grid grid-cols-2 gap-2">
                              {([3, 6] as const).map((count) => (
                                <button key={count} type="button" onClick={() => setCasheaInstallments(count)} className={`py-2 rounded-xl text-xs font-black border ${casheaInstallments === count ? 'bg-amber-500 text-white border-amber-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-amber-50'}`}>
                                  {count} cuotas
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <label htmlFor="cashea-initial-mode" className="text-xs font-black text-slate-700 block mb-1">Cómo ingresar la inicial:</label>
                            <select
                              id="cashea-initial-mode"
                              value={casheaInitialMode}
                              onChange={(e) => setCasheaInitialMode(e.target.value === 'usd' ? 'usd' : 'percent')}
                              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm font-bold"
                            >
                              <option value="percent">Porcentaje (%)</option>
                              <option value="usd">Monto fijo (USD)</option>
                            </select>
                          </div>
                          {casheaInitialMode === 'usd' ? (
                            <div>
                              <label htmlFor="cashea-initial-usd" className="text-xs font-black text-slate-700 block mb-1">Inicial a cobrar hoy (USD):</label>
                              <input id="cashea-initial-usd" type="text" inputMode="decimal" value={casheaInitialUsd}
                                onChange={(e) => setCasheaInitialUsd(e.target.value)}
                                placeholder="25,50"
                                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm font-bold"
                              />
                              {casheaInitialUsd.trim() && !casheaSplit && (
                                <p className="mt-1 text-xs text-red-700" role="alert">Ingresa un monto desde $0, menor al total y con hasta dos decimales.</p>
                              )}
                            </div>
                          ) : (
                          <div>
                            <label className="text-xs font-black text-slate-700 block mb-1">
                              Porcentaje de Inicial a cobrar hoy:
                            </label>
                            <div className="grid grid-cols-4 gap-1.5">
                              {[0, 40, 50, 60].map((pct) => (
                                <button
                                  key={pct}
                                  type="button"
                                  onClick={() => setCasheaDownPercent(pct)}
                                  className={`py-2 rounded-xl text-xs sm:text-sm font-black border transition cursor-pointer ${
                                    casheaDownPercent === pct
                                      ? 'bg-amber-500 text-white border-amber-600 shadow-2xs'
                                      : 'bg-white text-slate-700 border-slate-200 hover:bg-amber-100/50'
                                  }`}
                                >
                                  {pct}%
                                </button>
                              ))}
                              <div className="relative">
                                <input
                                  type="number"
                                  min="0"
                                  max="99"
                                  value={casheaDownPercent}
                                  onChange={(e) => setCasheaDownPercent(Math.min(99, Math.max(0, Number(e.target.value) || 0)))}
                                  className="w-full py-2 px-2 bg-white border border-slate-300 rounded-xl text-xs sm:text-sm font-black text-center text-slate-800"
                                  placeholder="%"
                                />
                              </div>
                            </div>
                          </div>

                          )}

                          {/* Cuenta para recibir la inicial */}
                          <div>
                            <label className="text-xs font-black text-slate-700 block mb-1">
                              Método para cobrar la inicial (entra en POSITIVO hoy):
                            </label>
                            <select
                              value={selectedDownAccount?.nombre ?? ''}
                              onChange={(e) => { setCasheaDownAccount(e.target.value); setCasheaVoucher(''); }}
                              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs sm:text-sm font-bold text-slate-800"
                            >
                              {casheaDownAccounts
                                .map((a, idx) => (
                                  <option key={idx} value={a.nombre}>
                                    {a.nombre} ({a.moneda})
                                  </option>
                                ))}
                            </select>
                          </div>

                          {casheaNeedsVoucher && <VoucherReferenceInput value={casheaVoucher} onChange={setCasheaVoucher} />}

                          {casheaSplit && (
                          <div className="p-3 bg-white rounded-xl border border-amber-200 text-xs sm:text-sm space-y-1.5 font-mono">
                            <div className="flex justify-between text-emerald-700 font-black">
                              <span>🟢 Inicial hoy:</span>
                              <span>
                                ${casheaSplit.initialUsd.toFixed(2)} USD
                                <span className="text-xs text-slate-500 ml-1.5">
                                  (~{(casheaSplit.initialUsd * effectiveExchangeRate).toFixed(2)} Bs)
                                </span>
                              </span>
                            </div>
                            <div className="flex justify-between text-amber-700 font-black">
                              <span>⏳ Saldo Cashea:</span>
                              <span>
                                ${casheaSplit.pendingUsd.toFixed(2)} USD (Por conciliar)
                              </span>
                            </div>
                            <div className="flex justify-between text-slate-700 font-bold">
                              <span>Estimado por cuota ({casheaInstallments}):</span>
                              <span>${casheaSplit.installmentUsd.toFixed(2)} USD</span>
                            </div>
                          </div>

                          )}
                          <button
                            type="button"
                            onClick={handleApplyCasheaPlan}
                            disabled={!casheaCanApply}
                            className="w-full py-2.5 bg-amber-500 hover:bg-amber-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-black rounded-xl text-xs sm:text-sm shadow-2xs transition cursor-pointer flex items-center justify-center gap-1.5"
                          >
                            <Check className="w-4 h-4" />
                            <span>Aplicar División Cashea al Cobro</span>
                          </button>
                        </div>
                      )}
                    </div>}

                    {/* BDV Pago Móvil Live Verification Callout */}
                    {bdvVerificationEnabled && paymentCondition === 'contado' && (isBdvMobileAccount(singlePaymentAccount) || isMixedPaymentOpen) && (
                      <div className="p-3.5 bg-red-50/70 border border-red-200 rounded-2xl space-y-2.5">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2 text-red-700 font-black text-xs sm:text-sm">
                            <Landmark className="w-4 h-4" />
                            <span>Conciliación BDV en Línea</span>
                          </div>
                          <span className="text-xs font-mono font-black px-2 py-0.5 rounded bg-white text-red-600 border border-red-200">
                            API 0102
                          </span>
                        </div>

                        {bdvVerifiedPayment ? (
                          <div className="bg-white p-3 rounded-xl border border-emerald-300 text-emerald-900 text-xs sm:text-sm space-y-2">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-2.5">
                                <ShieldCheck className="w-5 h-5 text-emerald-600" />
                                <div>
                                  <span className="font-black block text-sm">Pago BDV Verificado</span>
                                  <span className="text-xs text-slate-500 font-mono">
                                    Ref: {bdvVerifiedPayment.referencia} • {bdvVerifiedPayment.bdvApprovalCode}
                                  </span>
                                </div>
                              </div>
                              {bdvAccount && cents(remainingToPayUsd) > 0 && (
                                <button type="button" onClick={() => setShowBdvModal(true)}
                                  className="text-xs text-indigo-600 font-black hover:underline cursor-pointer">
                                  Comprobar otro pago
                                </button>
                              )}
                            </div>

                            <div className="pt-2 border-t border-emerald-100 flex items-center justify-between text-xs sm:text-sm font-mono">
                              <span className="text-slate-600 font-bold">Monto Comprobado:</span>
                              <span className="font-black text-emerald-700 text-sm sm:text-base">
                                {bdvVerifiedPayment.monto.toLocaleString('es-VE', { minimumFractionDigits: 2 })} Bs
                                <span className="text-slate-500 font-bold ml-1.5">
                                  (~${bdvVerifiedPayment.monto_equivalente_usd.toFixed(2)} USD)
                                </span>
                              </span>
                            </div>
                          </div>
                        ) : !bdvAccount ? (
                          <p className="text-xs text-slate-700">Selecciona una cuenta de Pago Móvil BDV en bolívares para comprobar el pago.</p>
                        ) : (
                          <div className="flex items-center justify-between gap-3">
                            <div>
                              <p className="text-xs sm:text-sm text-slate-700 font-bold">
                                Comprueba en segundos que los Bolívares ingresaron a la cuenta BDV.
                              </p>
                              <p className="text-xs text-slate-500 font-mono font-bold mt-0.5">
                                Monto Sugerido: {bdvExpectedAmount.toFixed(2)} Bs
                              </p>
                            </div>
                            <button
                              type="button"
                              id="open-bdv-verify-btn"
                              onClick={() => setShowBdvModal(true)}
                              className="px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-black flex items-center gap-1.5 shrink-0 shadow-2xs cursor-pointer transition"
                            >
                              <ShieldCheck className="w-4 h-4" />
                              <span>Comprobar</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* TOTAL A FACTURAR (NÚMEROS Y LETRAS AJUSTADOS AL CONTENEDOR) */}
                  <div className="bg-gradient-to-br from-white via-indigo-50/30 to-indigo-100/40 p-4 sm:p-5 rounded-2xl border-2 border-indigo-600/40 shadow-sm space-y-3">
                    <div className="flex justify-between items-center text-xs sm:text-sm text-slate-700 font-bold">
                      <span>Subtotal productos:</span>
                      <span className="font-mono font-bold text-slate-900 text-sm sm:text-base">${subtotalUsd.toFixed(2)}</span>
                    </div>
                    {discountUsd > 0 && (
                      <div className="flex justify-between items-center text-xs sm:text-sm text-emerald-700 font-bold">
                        <span>Descuento aplicado:</span>
                        <span className="font-mono font-bold text-sm sm:text-base">-${discountUsd.toFixed(2)}</span>
                      </div>
                    )}
                    {applyIva && (
                      <div className="flex justify-between items-center text-xs sm:text-sm text-slate-700 font-bold">
                        <span>{ivaIncluded ? 'IVA 16% incluido:' : 'IVA 16% adicional:'}</span>
                        <span className="font-mono font-bold text-slate-900 text-sm sm:text-base">${ivaUsd.toFixed(2)}</span>
                      </div>
                    )}
                    
                    <div className="pt-3 border-t-2 border-slate-300/80 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1">
                      <div className="min-w-0">
                        <span className="text-sm sm:text-base font-bold text-slate-900 uppercase tracking-tight block">
                          TOTAL A FACTURAR:
                        </span>
                        <span className="text-xs font-mono font-semibold text-slate-500">
                          Tasa Oficial: {effectiveExchangeRate.toFixed(2)} Bs/$
                        </span>
                      </div>
                      <div className="text-left sm:text-right mt-1 sm:mt-0 min-w-0">
                        <div className="text-xl sm:text-2xl lg:text-3xl font-black text-indigo-700 font-mono tracking-tight truncate">
                          ${totalUsd.toFixed(2)}
                        </div>
                        <div className="text-sm sm:text-lg font-bold text-slate-900 font-mono mt-0.5 truncate">
                          {totalBs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Bs
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Botón Principal de Facturación */}
                  <button
                    id="complete-sale-btn"
                    onClick={handleFinalizeSale}
                    disabled={cart.length === 0 || isFinalizing || !invoiceKeyReady || !posCheckoutReady}
                    className="w-full py-3 sm:py-3.5 px-4 bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99] disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-xs sm:text-sm uppercase tracking-wider rounded-xl shadow-md shadow-indigo-600/25 flex items-center justify-center gap-2 transition-all cursor-pointer disabled:cursor-not-allowed whitespace-nowrap truncate"
                  >
                    <Check className="w-4 h-4 stroke-[3] shrink-0" />
                    <span className="truncate">{isFinalizing ? 'Registrando venta…' : !posCheckoutReady ? 'Cargando datos de facturación…' : `Confirmar y Facturar Venta (${totalUsd.toFixed(2)})`}</span>
                  </button>

                </div>

              </div>
            </div>
          )}

        </div>

      </div>

      {/* Sticky Mobile Checkout Bar when in Catalog view on phone with items in cart */}
      {cart.length > 0 && mobileActiveView === 'catalog' && (
        <aside aria-label="Resumen de Facturación Móvil" className="lg:hidden fixed bottom-14 inset-x-0 p-3.5 bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-2xl z-30 flex items-center justify-between gap-3 animate-in slide-in-from-bottom-2">
          <div className="min-w-0">
            <span className="text-[11px] font-black text-slate-500 uppercase tracking-wider block">Total Factura:</span>
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-black text-indigo-700 font-mono tracking-tight">${totalUsd.toFixed(2)}</span>
              <span className="text-xs font-bold text-slate-600 font-mono">({totalBs.toFixed(0)} Bs)</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileActiveView('billing')}
            className="px-5 py-3 bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white font-black text-sm rounded-xl shadow-lg shadow-indigo-600/30 flex items-center gap-2 cursor-pointer shrink-0 transition"
          >
            <span>Ver Factura ({totalCartQuantity} {industry.unitLabel})</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </aside>
      )}

      {/* Post-Sale Receipt Modal */}
      <ReceiptModal sale={lastSale} onClose={() => setLastSale(null)} />

      {/* BDV Live Payment Verification Modal */}
      {bdvVerificationEnabled && showBdvModal && cart.length > 0 && paymentCondition === 'contado' && bdvAccount && <BdvVerificationModal
        key={activeCompanyId}
        onClose={() => setShowBdvModal(false)}
        expectedAmountBs={bdvExpectedAmount}
        saleExchangeRate={effectiveExchangeRate}
        initialCustomerPhone={customerPhone}
        initialCustomerRif={customerRif}
        onVerificationSuccess={handleBdvVerified}
      />}

    </div>
  );
};

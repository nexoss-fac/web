import React, { useState, useMemo, useEffect } from 'react';
import * as XLSX from 'xlsx';
import {
  Boxes,
  Search,
  Plus,
  Minus,
  AlertTriangle,
  ArrowUpRight,
  ArrowDownRight,
  TrendingUp,
  Filter,
  Layers,
  Edit2,
  Trash2,
  RotateCcw,
  CheckCircle2,
  Clock,
  ExternalLink,
  ShieldAlert,
  PackageCheck,
  Tag,
  Printer,
  FileSpreadsheet,
  Sparkles,
  UploadCloud,
  Barcode,
  Copy,
  List,
  LayoutGrid,
  Images,
} from 'lucide-react';
import { BarcodeCameraButton } from '../common/BarcodeCameraButton';
import { findProductsByBarcode } from '../../domain/barcodeCamera';
import { useStore } from '../../context/StoreContext';
import { ShoeProduct, ShoeType, MovementType, ProductCategory } from '../../types';
import { PurchaseProductPhoto } from './PurchaseProductPhoto';
import { ProductFormModal } from './ProductFormModal';
import { StockMovementModal } from './StockMovementModal';
import { descendingFootwearTags, groupFootwearModels } from '../../domain/footwearDisplayOrder';
import { inventoryMovementUnit } from '../../domain/inventoryMovementUnit';
import { ShoeLabelModal } from './ShoeLabelModal';
import { ProductionLabelModal } from './ProductionLabelModal';
import { ExcelImportModal } from './ExcelImportModal';
import { ShoeAiScannerModal } from './ShoeAiScannerModal';
import { BatchWhiteBackgroundModal } from './BatchWhiteBackgroundModal';
import { PurchaseInvoiceScanner } from './PurchaseInvoiceScanner';
import { PurchasePaymentsModal } from './PurchasePaymentsModal';
import { ShoeAiResult } from '../../services/aiShoeService';
import { COMPANY_INDUSTRIES, resolveIndustryTemplate } from '../../domain/companyIndustries';
import { AleInventoryAssistant } from './AleInventoryAssistant';

const PURCHASE_CATALOG_VIEWS = [
  { id: 'list', label: 'Lista', icon: List },
  { id: 'cards', label: 'Tarjetas', icon: LayoutGrid },
  { id: 'gallery', label: 'Galería', icon: Images },
] as const;
type PurchaseCatalogView = typeof PURCHASE_CATALOG_VIEWS[number]['id'];

interface InventoryManagerProps {
  canPrintProductionLabels?: boolean;
  groupShoeModels?: boolean;
  pendingAleReview?: { aiData: ShoeAiResult; image: string } | null;
  onAleReviewHandled?: () => void;
  inventoryAiAction?: 'purchase' | 'product' | null;
  onInventoryAiActionHandled?: () => void;
}

export const InventoryManager: React.FC<InventoryManagerProps> = ({ pendingAleReview, onAleReviewHandled, inventoryAiAction, onInventoryAiActionHandled, canPrintProductionLabels, groupShoeModels = false }) => {
  const industry = COMPANY_INDUSTRIES[resolveIndustryTemplate(localStorage.getItem('nexoss_active_company_industry'))];
  const isFootwear = resolveIndustryTemplate(localStorage.getItem('nexoss_active_company_industry')) === 'footwear';
  const stockUnit = industry.unitLabel;
  const productLabel = industry.productLabel;
  const {
    products,
    movements,
    exchangeRate,
    addProduct,
    addProductsBulk,
    updateProduct,
    adjustStock,
    adjustingStockIds,
    activeCompanyId,
    deleteProduct,
    userRole,
    forceSync,
  } = useStore();

  const catalogViewKey = `nexoss_purchase_catalog_view:${activeCompanyId}`;
  const [view, setView] = useState<PurchaseCatalogView>(() => {
    try {
      const saved = localStorage.getItem(catalogViewKey);
      if (saved === 'list' || saved === 'gallery') return saved;
    } catch { /* The preference is optional when storage is disabled. */ }
    return 'cards';
  });
  const chooseView = (value: PurchaseCatalogView) => {
    setView(value);
    try { localStorage.setItem(catalogViewKey, value); } catch { /* Keep in-session choice. */ }
  };
  const compact = view === 'list';
  const gallery = view === 'gallery';
  const cardPhotoSize = gallery ? 'h-64 w-full sm:h-72 xl:h-80' : 'h-48 w-full sm:h-56';
  const catalogColumns = gallery ? 'lg:grid-cols-2' : 'sm:grid-cols-2 2xl:grid-cols-3';
  const footwearColumns = compact
    ? ''
    : gallery
      ? 'xl:grid-cols-2'
      : groupShoeModels ? 'lg:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4';
  const tableCell = compact ? 'xl:px-3 xl:py-3' : '';
  const rowLabelClass = `mb-1 block text-[10px] lg:text-xs font-semibold text-slate-500 lg:text-slate-600 ${compact ? 'xl:hidden' : ''}`;

  const [activeSubTab, setActiveSubTab] = useState<'catalog' | 'kardex' | 'alerts'>('catalog');

  // Filter & Search states
  const [searchQuery, setSearchQuery] = useState('');
  const [scannedCode, setScannedCode] = useState<{ companyId: string; code: string } | null>(null);
  const productsFromScan = useMemo(() =>
    scannedCode?.companyId === activeCompanyId ? findProductsByBarcode(products, scannedCode.code) : null,
    [activeCompanyId, products, scannedCode]);
  const [selectedCategory, setSelectedCategory] = useState<string>('Todas');
  const [selectedBrand, setSelectedBrand] = useState('Todas');
  const [selectedType, setSelectedType] = useState('Todos');
  const [selectedSize, setSelectedSize] = useState('Todas');
  const [selectedStockStatus, setSelectedStockStatus] = useState<'todos' | 'critico' | 'agotado' | 'optimo'>('todos');

  const [productionLabelProduct, setProductionLabelProduct] = useState<ShoeProduct | null>(null);
  const fitgurtBluetoothLabels = activeCompanyId === 'd20b38eb-6cea-4b5f-85f1-b89b084e3a44';

  // Modals state
  const [isProductModalOpen, setIsProductModalOpen] = useState(false);
  const [showPhotoFirst, setShowPhotoFirst] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ShoeProduct | null>(null);
  const [isDuplicatingProduct, setIsDuplicatingProduct] = useState(false);
  const [isExcelModalOpen, setIsExcelModalOpen] = useState(false);
  const [isPurchaseInvoiceOpen, setIsPurchaseInvoiceOpen] = useState(false);
  const [purchasePaymentsCompany, setPurchasePaymentsCompany] = useState<string|null>(null);
  const [purchasePaymentsEnabledCompany, setPurchasePaymentsEnabledCompany] = useState<string|null>(null);
  useEffect(() => {
    setPurchasePaymentsEnabledCompany(null);
    if (!isFootwear || userRole !== 'admin' || !activeCompanyId) return;
    let live = true;
    fetch('/api/purchases/payments/status',{headers:{'X-Company-Id':activeCompanyId},cache:'no-store'})
      .then(r=>r.ok?r.json():null).then(body=>{
        if(live&&body?.enabled===true&&localStorage.getItem('nexoss_active_company_id')===activeCompanyId)setPurchasePaymentsEnabledCompany(activeCompanyId);
      }).catch(()=>{});
    return ()=>{live=false;};
  },[isFootwear,userRole,activeCompanyId]);
  const [isAiScannerOpen, setIsAiScannerOpen] = useState(false);
  const [isAleOpen, setIsAleOpen] = useState(false);
  const [initialAiData, setInitialAiData] = useState<ShoeAiResult | null>(null);
  const [initialAiImage, setInitialAiImage] = useState<string | null>(null);

  useEffect(() => {
    if (!inventoryAiAction) return;
    if (inventoryAiAction === 'purchase') setIsPurchaseInvoiceOpen(true);
    if (inventoryAiAction === 'product') {
      if (isFootwear) {
        setIsAiScannerOpen(true);
      } else {
        setEditingProduct(null);
        setIsDuplicatingProduct(false);
        setInitialAiData(null);
        setInitialAiImage(null);
        setShowPhotoFirst(true);
        setIsProductModalOpen(true);
      }
    }
    onInventoryAiActionHandled?.();
  }, [inventoryAiAction, isFootwear, onInventoryAiActionHandled]);

  useEffect(() => {
    if (!pendingAleReview || isProductModalOpen) return;
    setInitialAiData(pendingAleReview.aiData);
    setInitialAiImage(pendingAleReview.image);
    setEditingProduct(null);
    setIsDuplicatingProduct(false);
    setIsProductModalOpen(true);
    onAleReviewHandled?.();
  }, [pendingAleReview, isProductModalOpen, onAleReviewHandled]);

  const exportInventoryExcel = () => {
    const productById = new Map(products.map((p) => [p.id, p]));
    const headers = ['Nº','Fecha Creado','año','Mes','Fecha','Tipo De Movimiento','Tipo Documento','Numero Doc','Nombre','Clasificación de inventario','Codigo','Precio','Cantidad','Impuesto','Total','Descripcion'];
    const rows = movements.map((m, i) => {
      const p = productById.get(m.producto_id);
      const d = new Date(m.fecha);
      const precio = Number(p?.precio || 0);
      const cantidad = Number(m.cantidad || 0);
      return [i + 1, p?.created_at ? new Date(p.created_at).toLocaleString('es-VE') : '', d.getFullYear() || '', d.toLocaleDateString('es-VE',{month:'long'}), d.toLocaleDateString('es-VE'), m.tipo, m.tipo === 'venta' ? 'FACTURA' : 'MOVIMIENTO', m.id, m.producto_nombre, p?.clasificacion_inventario || 'Mercancía', m.sku, precio, cantidad, 0, precio * cantidad, m.motivo || ''];
    });
    const ws = XLSX.utils.aoa_to_sheet([
      ['PatentaDoc'],
      ['Libro de Inventario (Entrada - Salida)'],
      ['Contribuyente:','EMPRESA DE DEMOSTRACIÓN'],
      ['Fecha de Exportacion:',new Date().toLocaleString('es-VE')],
      ['Exportado Por:','EMPRESA DE DEMOSTRACIÓN'],
      [], headers, ...rows
    ]);
    ws['!merges']=[{s:{r:0,c:0},e:{r:0,c:15}},{s:{r:1,c:0},e:{r:1,c:15}}];
    ws['!cols']=headers.map((_,i)=>({wch:[6,20,8,14,14,22,16,20,32,26,20,14,12,12,16,35][i]}));
    ws['!autofilter']={ref:`A7:P${7+rows.length}`}; ws['!freeze']={xSplit:0,ySplit:7};
    const wb=XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb,ws,'Hoja1');
    XLSX.writeFile(wb,`NEXOSS_Libro_Inventario_Entrada_Salida_${new Date().toISOString().slice(0,10)}.xlsx`);
  };

  const [isMovementModalOpen, setIsMovementModalOpen] = useState(false);
  const [movementTargetProduct, setMovementTargetProduct] = useState<ShoeProduct | null>(null);

  // Shoe Label Printing Modal state
  const [isLabelModalOpen, setIsLabelModalOpen] = useState(false);
  const [labelProduct, setLabelProduct] = useState<ShoeProduct | null>(null);

  // Batch White Studio Background Modal state
  const [isBatchWhiteBgOpen, setIsBatchWhiteBgOpen] = useState(false);
  const [isGeneratingBarcodes, setIsGeneratingBarcodes] = useState(false);
  const productsWithoutBarcode = useMemo(
    () => products.filter((product) => !String(product.codigo_barras || '').trim()).length,
    [products]
  );

  const generateMissingInternalBarcodes = async () => {
    if (isGeneratingBarcodes || productsWithoutBarcode === 0) return;
    const confirmed = window.confirm(
      'Se asignará un código interno Code 128 único a cada zapato que no tenga código de barras. Los códigos existentes se conservarán. ¿Deseas continuar?'
    );
    if (!confirmed) return;
    setIsGeneratingBarcodes(true);
    try {
      const response = await fetch('/api/products/generate-internal-barcodes', { method: 'POST' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success !== true) {
        throw new Error(result.error || 'No se pudieron generar los códigos.');
      }
      await forceSync();
      window.alert(
        result.assigned > 0
          ? 'Se asignaron ' + result.assigned + ' códigos Code 128. Los códigos anteriores se conservaron.'
          : 'Todos los zapatos ya tenían un código de barras. No hubo cambios.'
      );
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Ocurrió un error al generar los códigos.');
    } finally {
      setIsGeneratingBarcodes(false);
    }
  };

  const handleOpenLabelModal = (p: ShoeProduct) => {
    setLabelProduct(p);
    setIsLabelModalOpen(true);
  };

  // Quick kardex filter
  const [kardexFilterType, setKardexFilterType] = useState<string>('todos');

  // Metrics calculations
  const totalPairs = useMemo(() => {
    return products.filter((p) => p.activo).reduce((sum, p) => sum + p.stock, 0);
  }, [products]);

  const inventoryValueCost = useMemo(() => {
    return products.filter((p) => p.activo).reduce((sum, p) => sum + p.costo * p.stock, 0);
  }, [products]);

  const inventoryValueRetail = useMemo(() => {
    return products.filter((p) => p.activo).reduce((sum, p) => sum + p.precio * p.stock, 0);
  }, [products]);

  const potentialProfit = inventoryValueRetail - inventoryValueCost;

  const criticalItems = useMemo(() => {
    return products.filter((p) => p.activo && p.stock <= p.stock_minimo);
  }, [products]);

  // Unique brands & types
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
  const shoeSizes = groupShoeModels ? ['Todas', ...descendingFootwearTags(products.filter(p => p.activo))] : ['Todas', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45'];

  // Filtered Products
  const filteredProducts = useMemo(() => {
    if (productsFromScan) return productsFromScan;
    const query = (searchQuery || '').toLowerCase().trim();
    return products.filter((p) => {
      if (!p || !p.activo) return false;

      const matchCategory =
        selectedCategory === 'Todas' || (p.categoria || industry.initialCategories[0]) === selectedCategory;

      const nombre = (p.nombre || '').toLowerCase();
      const modelo = (p.modelo || '').toLowerCase();
      const sku = (p.sku || '').toLowerCase();
      const barcode = String(p.codigo_barras || '').toLowerCase();
      const color = (p.color || '').toLowerCase();
      const marca = (p.marca || '').toLowerCase();
      const clasificacionInventario = (p.clasificacion_inventario || 'Mercancía').toLowerCase();
      const talla = String(p.talla || '').trim();

      const matchSearch =
        !query ||
        nombre.includes(query) ||
        modelo.includes(query) ||
        sku.includes(query) ||
        barcode.includes(query) ||
        color.includes(query) ||
        marca.includes(query) ||
        clasificacionInventario.includes(query) ||
        talla.toLowerCase().includes(query);

      const matchBrand = selectedBrand === 'Todas' || (p.marca || '') === selectedBrand;
      const matchType =
        selectedType === 'Todos' ||
        (p.tipo || '').toLowerCase() === selectedType.toLowerCase() ||
        (p.tipo || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') ===
          selectedType.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const matchSize = selectedSize === 'Todas' || talla === selectedSize;

      let matchStock = true;
      if (selectedStockStatus === 'critico') {
        matchStock = p.stock <= p.stock_minimo && p.stock > 0;
      } else if (selectedStockStatus === 'agotado') {
        matchStock = p.stock === 0;
      } else if (selectedStockStatus === 'optimo') {
        matchStock = p.stock > p.stock_minimo;
      }

      return matchCategory && matchSearch && matchBrand && matchType && matchSize && matchStock;
    });
  }, [products, searchQuery, selectedCategory, selectedBrand, selectedType, selectedSize, selectedStockStatus, productsFromScan]);

  const groupedModels = useMemo(() => isFootwear && groupShoeModels
    ? groupFootwearModels(filteredProducts, products)
    : [], [isFootwear, groupShoeModels, filteredProducts, products]);

  // Filtered movements for Kardex
  const filteredMovements = useMemo(() => {
    if (kardexFilterType === 'todos') return movements;
    return movements.filter((m) => m.tipo === kardexFilterType);
  }, [movements, kardexFilterType]);

  const handleOpenEdit = (p: ShoeProduct) => {
    setIsDuplicatingProduct(false);
    setEditingProduct(p);
    setIsProductModalOpen(true);
  };

  const handleOpenDuplicate = (p: ShoeProduct) => {
    setIsDuplicatingProduct(true);
    setEditingProduct(p);
    setIsProductModalOpen(true);
  };

  const handleOpenMovement = (p: ShoeProduct) => {
    setMovementTargetProduct(p);
    setIsMovementModalOpen(true);
  };

  const handleQuickRestock = (p: ShoeProduct, qty: number = 10) => {
    adjustStock(p.id, qty, `Reabastecimiento de ${qty} ${stockUnit}`, 'entrada');
  };

  const compactActionStyle = isFootwear ? { fontSize: '14px', lineHeight: 1.25, minBlockSize: '44px' } : undefined;
  const compactStatLabel = isFootwear ? { fontSize: '14px', lineHeight: 1.25 } : undefined;
  const compactStatValue = isFootwear ? { fontSize: '20px', lineHeight: 1.2 } : undefined;

  return (
    <div className={`max-w-7xl mx-auto ${isFootwear ? 'space-y-3' : 'space-y-6'}`}>
      
      {/* Header & Main Stats */}
      <div className={isFootwear ? "flex flex-col gap-2" : "flex flex-col md:flex-row md:items-center justify-between gap-4"}>
        <div>
          <h1 className="text-xl lg:text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Boxes className="w-5 h-5 text-indigo-600" />
            <span>{isFootwear ? 'Compras e inventario' : 'Compras / Inventario / Entradas'}</span>
          </h1>
          {!isFootwear && (
            <p className="text-xs lg:text-sm text-slate-500 mt-0.5">Control de existencias, entradas, mermas y reposición.</p>
          )}
        </div>

        {/* Action Buttons: Primary + Clean Toolbar */}
        <div role="group" aria-label="Acciones de inventario" className={isFootwear ? "flex flex-wrap items-center gap-1.5" : "flex items-center gap-2 self-start md:self-auto flex-wrap"}>
          <button
            id="scan-purchase-invoice-btn"
            style={compactActionStyle}
            type="button"
            onClick={() => setIsPurchaseInvoiceOpen(true)}
            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs lg:text-sm flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            title="Leer una factura de proveedor, revisar sus renglones y registrar la entrada de inventario"
          >
            <UploadCloud className="w-4 h-4" />
            <span>{isFootwear ? 'Leer factura' : 'Leer factura de compra'}</span>
          </button>
          {isFootwear && userRole === 'admin' && purchasePaymentsEnabledCompany===activeCompanyId && (
            <button type="button" style={compactActionStyle} onClick={() => setPurchasePaymentsCompany(activeCompanyId)}
              className="px-3.5 py-2 bg-white hover:bg-indigo-50 text-indigo-700 font-bold rounded-xl text-xs lg:text-sm border border-indigo-200 flex items-center gap-1.5"
              title="Revisar facturas confirmadas, registrar pagos ya realizados y consultar sus asientos">
              <FileSpreadsheet className="w-4 h-4"/><span>Facturas y pagos</span>
            </button>
          )}
          <button
            id="new-product-btn"
            style={compactActionStyle}
            type="button"
            onClick={() => {
              setEditingProduct(null);
              setInitialAiData(null);
              setInitialAiImage(null);
              setIsProductModalOpen(true);
            }}
            className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-bold rounded-xl text-xs lg:text-sm flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer shrink-0 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Producto nuevo</span>
          </button>

          {!isFootwear && (
            <button
              id="open-ale-assistant-btn"
              type="button"
              onClick={() => setIsAleOpen(true)}
              className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-cyan-300 font-semibold rounded-xl text-xs lg:text-sm flex items-center gap-1.5 shadow-xs transition cursor-pointer shrink-0 whitespace-nowrap border border-slate-700"
              title="Lexx: asistente de recepción y reconocimiento de productos"
            >
              <Sparkles className="w-4 h-4 text-cyan-400" />
              <span>Lexx · Asistente IA</span>
            </button>
          )}

          <button
            id="export-inventory-excel-btn"
            style={compactActionStyle}
            type="button"
            onClick={exportInventoryExcel}
            className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 font-semibold rounded-xl text-xs lg:text-sm flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer shrink-0 whitespace-nowrap border border-slate-200"
            title="Exportar libro de inventario con el formato de PatentaDoc"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
            <span>{isFootwear ? 'Exportar' : 'Exportar Inventario'}</span>
          </button>

          {isFootwear && userRole === 'admin' && (
            <button
              id="generate-code128-btn"
            style={compactActionStyle}
              type="button"
              onClick={generateMissingInternalBarcodes}
              disabled={isGeneratingBarcodes || productsWithoutBarcode === 0}
              className="px-3 py-2 bg-violet-600 hover:bg-violet-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-semibold rounded-xl text-xs lg:text-sm flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              title="Asignar códigos internos Code 128 a los zapatos que aún no tienen código"
            >
              <Barcode className="w-4 h-4" />
              <span>{isGeneratingBarcodes ? 'Generando…' : 'Generar Code 128 (' + productsWithoutBarcode + ')'}</span>
            </button>
          )}

          <button
            id="import-excel-btn"
            style={compactActionStyle}
            type="button"
            onClick={() => setIsExcelModalOpen(true)}
            className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-semibold rounded-xl text-xs lg:text-sm flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            title="Importar inventario masivo desde Excel (.xlsx / .csv)"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>{isFootwear ? 'Importar Excel/CSV' : 'Excel / CSV'}</span>
          </button>

{isFootwear && (
<button
            id="batch-white-bg-btn"
            style={compactActionStyle}
            type="button"
            onClick={() => setIsBatchWhiteBgOpen(true)}
            className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 font-semibold rounded-xl text-xs lg:text-sm flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer border border-slate-200 shrink-0 whitespace-nowrap"
            title="Poner fondo blanco puro de estudio a todos los calzados registrados"
          >
            <Sparkles className="w-4 h-4 text-amber-500" />
            <span>Fondo Blanco</span>
          </button>
          )}
        </div>
      </div>


      {/* KPI Cards Grid (High Density 4-Card Pattern) */}
      <div className={`grid grid-cols-2 lg:grid-cols-4 ${isFootwear ? 'gap-2' : 'gap-4'}`}>
        
        {/* Total Pairs */}
        <div className={`min-w-0 bg-white ${isFootwear ? 'px-3 py-2' : 'p-4'} rounded-xl border border-slate-200 shadow-xs`}>
          <div className="flex items-center justify-between">
            <span style={compactStatLabel} className="text-xs lg:text-sm font-medium text-slate-500 lg:text-slate-700">Total en Almacén</span>
            <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Boxes className="w-4 h-4" />
            </div>
          </div>
          <div style={compactStatValue} className={`${isFootwear ? 'mt-1' : 'mt-2'} text-2xl font-bold text-slate-900 font-mono`}>
            {totalPairs} <span className="text-xs lg:text-sm font-normal text-slate-500">{stockUnit}</span>
          </div>
          <div style={compactStatLabel} className="text-[10px] lg:text-xs text-slate-400 lg:text-slate-600 mt-1 font-medium">
            En {products.filter((p) => p.activo).length} {isFootwear ? 'modelos y tallas' : 'articulos registrados'}
          </div>
        </div>

        {/* Valuation at Cost */}
        <div className={`min-w-0 bg-white ${isFootwear ? 'px-3 py-2' : 'p-4'} rounded-xl border border-slate-200 shadow-xs`}>
          <div className="flex items-center justify-between">
            <span style={compactStatLabel} className="text-xs lg:text-sm font-medium text-slate-500 lg:text-slate-700">Valor a Costo</span>
            <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div style={compactStatValue} className={`${isFootwear ? 'mt-1' : 'mt-2'} text-2xl font-bold text-slate-900 font-mono`}>
            ${inventoryValueCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div style={compactStatLabel} className="text-[10px] lg:text-xs text-slate-400 lg:text-slate-600 mt-1 font-medium">
            Inversión inmovilizada en stock
          </div>
        </div>

        {/* Valuation at Retail (Revenue Potential) */}
        <div className={`min-w-0 bg-white ${isFootwear ? 'px-3 py-2' : 'p-4'} rounded-xl border border-slate-200 shadow-xs`}>
          <div className="flex items-center justify-between">
            <span style={compactStatLabel} className="text-xs lg:text-sm font-medium text-slate-500 lg:text-slate-700">Valor Venta (PVP)</span>
            <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <PackageCheck className="w-4 h-4" />
            </div>
          </div>
          <div style={compactStatValue} className={`${isFootwear ? 'mt-1' : 'mt-2'} text-2xl font-bold text-emerald-600 font-mono`}>
            ${inventoryValueRetail.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div style={compactStatLabel} className="text-[10px] lg:text-xs text-emerald-600 font-semibold mt-1">
            Ganancia bruta proyectada: +${potentialProfit.toFixed(2)}
          </div>
        </div>

        {/* Critical Stock Alerts */}
        <div
          onClick={() => setActiveSubTab('alerts')}
          className={`min-w-0 bg-white ${isFootwear ? 'px-3 py-2' : 'p-4'} rounded-xl border border-slate-200 shadow-xs cursor-pointer hover:border-rose-400 transition-colors`}
        >
          <div className="flex items-center justify-between">
            <span style={compactStatLabel} className="text-xs lg:text-sm font-medium text-slate-500 lg:text-slate-700">Stock Crítico</span>
            <div className="w-8 h-8 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center">
              <ShieldAlert className="w-4 h-4" />
            </div>
          </div>
          <div style={compactStatValue} className={`${isFootwear ? 'mt-1' : 'mt-2'} text-2xl font-bold text-rose-600 font-mono flex items-center gap-2`}>
            <span>{criticalItems.length}</span>
            {criticalItems.length > 0 && (
              <span className="text-[10px] lg:text-xs px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-sans font-bold">
                Requiere compra
              </span>
            )}
          </div>
          <div style={compactStatLabel} className="text-[10px] lg:text-xs text-slate-400 lg:text-slate-600 mt-1 font-medium">
            {criticalItems.filter((i) => i.stock === 0).length} agotados totalmente
          </div>
        </div>

      </div>

      {/* Subtabs Navigation */}
      <div className="flex items-center border-b border-slate-200 gap-6 lg:flex-wrap lg:gap-x-6 lg:gap-y-2 text-xs lg:text-sm font-semibold">
        <button
          onClick={() => setActiveSubTab('catalog')}
          className={`pb-3 border-b-2 transition flex items-center gap-2 cursor-pointer ${
            activeSubTab === 'catalog'
              ? 'border-indigo-600 text-indigo-600 font-bold'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Boxes className="w-4 h-4" />
          <span>Catálogo y Existencias Físicas ({products.length})</span>
        </button>

        <button
          onClick={() => setActiveSubTab('kardex')}
          className={`pb-3 border-b-2 transition flex items-center gap-2 cursor-pointer ${
            activeSubTab === 'kardex'
              ? 'border-indigo-600 text-indigo-600 font-bold'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Clock className="w-4 h-4" />
          <span>Bitácora de Movimientos ({movements.length})</span>
        </button>

        <button
          onClick={() => setActiveSubTab('alerts')}
          className={`pb-3 border-b-2 transition flex items-center gap-2 cursor-pointer ${
            activeSubTab === 'alerts'
              ? 'border-indigo-600 text-indigo-600 font-bold'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <AlertTriangle className="w-4 h-4" />
          <span>Alertas de Reposición ({criticalItems.length})</span>
        </button>
      </div>

      {/* SUBTAB 1: CATALOG & INVENTORY TABLE */}
      {activeSubTab === 'catalog' && (
        <div className="space-y-4">
          
          {/* Filters Bar */}
          <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs space-y-3">
            {/* Category Quick Filter Pills */}
            <div className="flex flex-wrap items-center gap-1.5 pb-1 border-b border-slate-100 text-xs lg:text-sm">
              <span className="text-slate-400 font-semibold mr-1 text-[11px] lg:text-sm">Categoría:</span>
              {(isFootwear ? [
                { id: 'Todas', label: 'Todas' },
                { id: 'Calzado', label: '👟 Calzado' },
                { id: 'Gorras', label: '🧢 Gorras' },
                { id: 'Medias', label: '🧦 Medias' },
                { id: 'Accesorios', label: '🎒 Accesorios' },
                { id: 'Ropa', label: '👕 Ropa' },
                { id: 'Otros', label: '📦 Otros' },
              ] : industry.initialCategories.map((category) => ({ id: category, label: category }))).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs lg:text-sm font-semibold transition-colors cursor-pointer ${
                    selectedCategory === cat.id
                      ? 'bg-indigo-600 text-white font-bold shadow-xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
              
              {/* Search input */}
              <div className="sm:col-span-2">
              <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => { setSearchQuery(e.target.value); setScannedCode(null); }}
                  placeholder="Buscar modelo, SKU, EAN/UPC, color..."
                  className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs lg:text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white"
                />
              </div>

                <BarcodeCameraButton key={activeCompanyId} onScan={code => {
                  setSearchQuery(code);
                  setScannedCode({ companyId: activeCompanyId, code });
                }} />
              </div>
              {productsFromScan && <p role="status" className="mt-1 text-[11px] lg:text-sm text-slate-600">
                {productsFromScan.length === 0 ? 'No hay un producto con este código.' :
                  productsFromScan.length > 1 ? 'Hay varios productos con este código. Revisa las coincidencias.' :
                  'Coincidencia por código de barras.'}
              </p>}
              </div>

              {/* Brand Filter */}
              <div>
                <select
                  value={selectedBrand}
                  onChange={(e) => setSelectedBrand(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs lg:text-sm text-slate-800 focus:outline-none focus:border-indigo-500 focus:bg-white"
                >
                  <option value="Todas">Todas las Marcas</option>
                  {brands.filter((b) => b !== 'Todas').map((b) => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                </select>
              </div>

{/* Type Filter */}
              {isFootwear && (
              <div>
                <select
                  value={selectedType}
                  onChange={(e) => setSelectedType(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs lg:text-sm text-slate-800 focus:outline-none focus:border-indigo-500 focus:bg-white"
                >
                  {shoeTypes.map((t) => (
                    <option key={t} value={t}>{t === 'Todos' ? 'Todos los Tipos' : t}</option>
                  ))}
                </select>
              </div>
          )}

              {/* Stock Status Filter */}
              <div>
                <select
                  value={selectedStockStatus}
                  onChange={(e) => setSelectedStockStatus(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs lg:text-sm text-slate-800 focus:outline-none focus:border-indigo-500 focus:bg-white"
                >
                  <option value="todos">Todos los Estados</option>
                  <option value="critico">⚠️ Stock Crítico (≤ Mínimo)</option>
                  <option value="agotado">{isFootwear ? 'Agotados (0 pares)' : 'Sin existencias (0)'}</option>
                  <option value="optimo">✅ Stock Óptimo</option>
                </select>
              </div>

            </div>

            {/* Quick Size filter pills */}
            {isFootwear && (
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 text-xs lg:text-sm">
              <span className="text-slate-400 font-semibold mr-1 text-[11px] lg:text-sm">Tallas:</span>
              {shoeSizes.map((sz) => (
                <button
                  key={sz}
                  onClick={() => setSelectedSize(sz)}
                  className={`px-2 py-0.5 rounded font-mono text-[11px] lg:text-sm transition-colors cursor-pointer ${
                    selectedSize === sz
                      ? 'bg-indigo-600 text-white font-bold'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>
            )}
          </div>

          <div role="group" aria-label="Vista de productos en Compras" className="flex flex-wrap items-center gap-1">
            {PURCHASE_CATALOG_VIEWS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                onClick={() => chooseView(id)}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs lg:text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${view === id ? 'border-indigo-700 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>

          {isFootwear && (
            <div data-compact-shoe-grid={groupShoeModels && view === 'cards' ? '' : undefined} className={`grid grid-cols-1 gap-4 ${footwearColumns}`}>
              {(groupShoeModels ? groupedModels : filteredProducts.map(p => ({ key: p.id, label: p.nombre, representative: p, variants: [p] }))).map(({ key, label, representative, variants }) => (
                <article key={key} data-compact-shoe-card={groupShoeModels && view === 'cards' ? '' : undefined} className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                  {groupShoeModels && <header className={`border-b border-slate-100 p-4 ${compact ? 'flex items-center gap-3' : 'space-y-3'}`}>
                    <PurchaseProductPhoto
                      src={representative.imagen || variants.find(p => p.imagen)?.imagen}
                      alt={label}
                      compact={compact}
                      className={compact ? 'h-20 w-20 shrink-0' : cardPhotoSize}
                    />
                    <div className="min-w-0">
                      <div className="break-words text-[10px] lg:text-xs font-bold uppercase tracking-wider text-indigo-600">{representative.marca} {representative.modelo && `· ${representative.modelo}`}</div>
                      <h3 className="break-words text-base font-bold text-slate-900">{label}</h3>
                    </div>
                  </header>}
                  <div className="divide-y divide-slate-100">
                  {variants.map((p) => {
                const isOutOfStock = p.stock === 0;
                const isLowStock = p.stock > 0 && p.stock <= p.stock_minimo;
                return (
                  <div key={p.id} className="min-w-0">
                    {groupShoeModels ? <div className="px-4 pt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="font-bold text-slate-900">{p.talla ? `Talla ${p.talla}` : 'Sin talla'}{p.color && ` · ${p.color}`}</span>
                      <span className={isOutOfStock ? 'text-rose-700' : isLowStock ? 'text-amber-700' : 'text-emerald-700'}>{p.stock > 0 ? `${p.stock} pares` : 'Agotado'}</span>
                    </div> : <div className={`relative p-3 ${compact ? 'flex items-center gap-2' : ''}`}>
                      <PurchaseProductPhoto src={p.imagen} alt={p.nombre} compact={compact} className={compact ? 'h-20 w-20 shrink-0' : cardPhotoSize} />
                      <div className={compact ? 'flex flex-wrap gap-2' : 'absolute inset-x-5 top-5 flex flex-wrap justify-between gap-2'}>
                        <span className="rounded-md bg-slate-900 px-2.5 py-1 text-xs lg:text-sm font-bold text-white shadow">Talla: {p.talla}</span>
                        <span className={`rounded-full px-2 py-1 text-[10px] lg:text-xs font-bold ${isOutOfStock ? 'bg-rose-100 text-rose-700' : isLowStock ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>
                          {isOutOfStock ? 'AGOTADO' : isLowStock ? `Últimos ${p.stock}` : `${p.stock} pares`}
                        </span>
                      </div>
                    </div>}
                    <div className="px-4 pb-4 flex-1 flex flex-col">
                      {!groupShoeModels && <><div className="text-[10px] lg:text-xs uppercase tracking-wider font-bold text-indigo-600">{p.marca} · {p.tipo}</div>
                      <h3 className="mt-1 wrap-anywhere text-sm font-bold leading-snug text-slate-900">{p.nombre}</h3>
                      <div className="mt-1 text-xs lg:text-sm text-slate-500">
                        <div className="font-medium text-slate-600">{p.color || 'Color no indicado'}</div>
                        {p.descripcion && (
                          <details className="group mt-1">
                            <summary className="list-none cursor-pointer [&::-webkit-details-marker]:hidden">
                              <span className="block max-h-[2.45rem] overflow-hidden leading-relaxed group-open:max-h-none">{p.descripcion}</span>
                              <span className="mt-1 inline-flex text-[11px] lg:text-sm font-semibold text-indigo-600 group-open:hidden">Leer más</span>
                              <span className="mt-1 hidden text-[11px] lg:text-sm font-semibold text-indigo-600 group-open:inline">Ver menos</span>
                            </summary>
                          </details>
                        )}
                      </div>
                      </>}
                      <div className="mt-3 pt-3 border-t border-slate-100 flex items-end justify-between gap-2">
                        <div><div className="text-xl font-extrabold text-slate-900 font-mono">${(p.precio || 0).toFixed(2)}</div><div className="text-[10px] lg:text-xs text-slate-400">{((p.precio || 0) * exchangeRate).toFixed(0)} Bs · SKU {p.sku}</div></div>
                        <div className="text-right"><div className="text-[10px] lg:text-xs text-slate-400">Costo</div><div className="text-sm font-semibold text-slate-700">${(p.costo || 0).toFixed(2)}</div></div>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        {userRole === 'admin' && <button type="button" onClick={() => handleOpenDuplicate(p)} title="Duplicar ficha para otra talla" className="flex-1 min-w-[92px] px-2.5 py-2 rounded-lg bg-violet-50 border border-violet-200 text-violet-700 text-xs lg:text-sm font-bold hover:bg-violet-100 flex items-center justify-center gap-1.5"><Copy className="w-3.5 h-3.5" />Duplicar</button>}
                        <button type="button" onClick={() => handleOpenEdit(p)} title="Editar calzado" className="px-3 py-2 rounded-lg bg-slate-100 text-slate-700 text-xs lg:text-sm font-semibold hover:bg-slate-200"><Edit2 className="w-3.5 h-3.5" /></button>
                        {userRole === 'admin' && (
                          <button
                            type="button"
                            onClick={() => {
                              if (confirm(`¿Retirar ${p.nombre} (talla ${p.talla}) del catálogo?`)) {
                                deleteProduct(p.id);
                              }
                            }}
                            title="Eliminar del catálogo"
                            aria-label={`Eliminar ${p.nombre}, talla ${p.talla}`}
                            className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-600 text-xs lg:text-sm font-semibold hover:bg-rose-100"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button type="button" onClick={() => handleOpenMovement(p)} title="Ver movimientos y lotes" className="px-3 py-2 rounded-lg bg-slate-100 text-slate-700 text-xs lg:text-sm font-semibold hover:bg-slate-200">Lote</button>
                        <button type="button" onClick={() => handleOpenLabelModal(p)} title="Imprimir etiqueta" className="px-3 py-2 rounded-lg bg-indigo-50 text-indigo-700 text-xs lg:text-sm font-semibold hover:bg-indigo-100"><Tag className="w-3.5 h-3.5" /></button>
                        <button type="button" disabled={p.stock <= 0 || adjustingStockIds.has(activeCompanyId + ':' + p.id)} onClick={() => adjustStock(p.id, -1, 'Ajuste rápido manual (-1 par)', 'salida_ajuste')} title="Restar 1 par" className="px-3 py-2 rounded-lg bg-slate-100 text-slate-700 text-xs lg:text-sm disabled:opacity-30">−1</button>
                        <button type="button" disabled={adjustingStockIds.has(activeCompanyId + ':' + p.id)} onClick={() => adjustStock(p.id, 1, 'Ingreso rápido manual (+1 par)', 'entrada')} title="Sumar 1 par" className="px-3 py-2 rounded-lg bg-slate-100 text-slate-700 text-xs lg:text-sm">+1</button>
                      </div>
                    </div>
                  </div>
                );
              })}
                  </div>
                </article>
              ))}
            </div>
          )}
          {!isFootwear && <div className={compact ? 'xl:overflow-hidden xl:rounded-xl xl:border xl:border-slate-200 xl:bg-white xl:shadow-xs' : ''}>
            <div className={compact ? 'xl:overflow-x-auto' : ''}>
              <table role="table" className={`block w-full text-left text-xs lg:text-sm ${compact ? 'xl:table xl:min-w-[920px]' : ''}`}>
                <thead role="rowgroup" className={`sr-only border-b border-slate-200 bg-slate-50 text-[10px] lg:text-xs font-bold uppercase tracking-wide text-slate-500 lg:text-slate-700 ${compact ? 'xl:not-sr-only' : ''}`}>
                  <tr role="row">
                    <th role="columnheader" scope="col" className="py-3 px-4 min-w-[245px]">{isFootwear ? 'Calzado / Modelo' : productLabel}</th>
                    <th role="columnheader" scope="col" className="py-3 px-2.5 text-center min-w-[65px]">{industry.variantLabel}</th>
                    <th role="columnheader" scope="col" className="py-3 px-3 min-w-[110px]">Marca / Categoría</th>
                    <th role="columnheader" scope="col" className="py-3 px-3 text-right min-w-[75px]">Costo ($)</th>
                    <th role="columnheader" scope="col" className="py-3 px-3 text-right min-w-[85px]">PVP ($)</th>
                    <th role="columnheader" scope="col" className="py-3 px-3 text-right min-w-[80px]">Margen</th>
                    <th role="columnheader" scope="col" className="py-3 px-3 text-center min-w-[110px]">Stock en Vivo</th>
                    <th role="columnheader" scope="col" className="py-3 px-3 text-center min-w-[172px] whitespace-nowrap">Acciones</th>
                  </tr>
                </thead>

                <tbody role="rowgroup" className={`grid gap-4 ${compact ? 'xl:table-row-group xl:divide-y xl:divide-slate-100' : catalogColumns}`}>
                  {filteredProducts.length === 0 ? (
                    <tr role="row" className={`col-span-full block ${compact ? 'xl:table-row' : ''}`}>
                      <td role="cell" colSpan={8} className={`block py-12 text-center text-slate-400 ${compact ? 'xl:table-cell' : ''}`}>
                        <div className="flex flex-col items-center justify-center gap-2">
                          <Boxes className="w-8 h-8 text-slate-300" />
                          <p className="text-xs font-semibold text-slate-600">
                            {products.length === 0
                              ? 'No hay modelos registrados en el almacén.'
                              : 'No se encontraron modelos con los filtros seleccionados.'}
                          </p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredProducts.map((p) => {
                      const isOutOfStock = p.stock === 0;
                      const isLowStock = p.stock > 0 && p.stock <= p.stock_minimo;
                      const marginAmount = p.precio - p.costo;
                      const marginPercent = p.precio > 0 ? (marginAmount / p.precio) * 100 : 0;

                      return (
                        <tr
                          role="row"
                          key={p.id}
                          className={`grid min-w-0 grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-xs transition-colors ${compact ? 'xl:table-row xl:rounded-none xl:border-0 xl:p-0 xl:shadow-none xl:hover:bg-slate-50/80' : ''}`}
                        >
                          {/* Large image and readable name at any viewport width. */}
                          <td role="cell" className={`col-span-2 min-w-0 ${compact ? 'xl:px-4 xl:py-3' : ''}`}>
                            <div className={`flex min-w-0 gap-3 ${compact ? 'items-center' : 'flex-col'}`}>
                              <PurchaseProductPhoto src={p.imagen} alt={p.nombre} compact={compact} className={compact ? 'h-16 w-16 shrink-0' : cardPhotoSize} />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5 text-sm lg:text-base font-bold text-slate-900">
                                  <span className="min-w-0 wrap-anywhere">{p.nombre}</span>
                                  {p.es_original === false ? (
                                    <span
                                      className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] lg:text-xs font-bold border border-amber-200"
                                      title="Producto marcado como réplica (no original)"
                                    >
                                      RÉPLICA
                                    </span>
                                  ) : (
                                    <span
                                      className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[9px] lg:text-xs font-bold border border-emerald-200"
                                      title="Producto original / auténtico"
                                    >
                                      ORIGINAL
                                    </span>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-x-2 break-all text-[10px] lg:text-xs text-slate-500">
                                  {p.color && <span>{p.color}</span>}
                                  <span className="font-mono">{p.sku}</span>
                                </div>
                                <div className="text-[10px] lg:text-xs text-indigo-600">{p.clasificacion_inventario || 'Mercancía'}</div>
                              </div>
                            </div>
                          </td>

                          {/* Size */}
                          <td role="cell" className={`min-w-0 ${tableCell}`}>
                            <span aria-hidden="true" className={rowLabelClass}>{industry.variantLabel}</span>
                            <span className="inline-block max-w-full break-words px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-800 font-mono font-bold text-xs">
                              {p.talla}
                            </span>
                          </td>

                          {/* The non-footwear table uses the catalog category, not the legacy shoe type. */}
                          <td role="cell" className={`min-w-0 break-words ${tableCell}`}>
                            <span aria-hidden="true" className={rowLabelClass}>Marca / Categoría</span>
                            <div className="font-semibold text-slate-800">{p.marca}</div>
                            <div className="text-[10px] lg:text-xs text-slate-400 lg:text-slate-600">
                              {p.categoria && p.categoria !== 'Calzado'
                                ? p.categoria
                                : p.clasificacion_inventario || 'Sin categoría'}
                            </div>
                          </td>

                          {/* Cost */}
                          <td role="cell" className={`font-mono text-slate-500 lg:text-slate-700 ${compact ? `${tableCell} xl:text-right` : ''}`}>
                            <span aria-hidden="true" className={`font-sans ${rowLabelClass}`}>Costo ($)</span>
                            ${(p.costo ?? 0).toFixed(2)}
                          </td>

                          {/* Sale Price */}
                          <td role="cell" className={`font-mono ${compact ? `${tableCell} xl:text-right` : ''}`}>
                            <span aria-hidden="true" className={`font-sans ${rowLabelClass}`}>PVP ($)</span>
                            <div className="font-bold text-slate-900">${(p.precio ?? 0).toFixed(2)}</div>
                            <div className="text-[10px] lg:text-xs text-slate-400 lg:text-slate-600">{((p.precio ?? 0) * exchangeRate).toFixed(0)} Bs</div>
                          </td>

                          {/* Margin */}
                          <td role="cell" className={`font-mono ${compact ? `${tableCell} xl:text-right` : ''}`}>
                            <span aria-hidden="true" className={`font-sans ${rowLabelClass}`}>Margen</span>
                            <span className="text-emerald-600 font-semibold">
                              +${marginAmount.toFixed(2)}
                            </span>
                            <div className="text-[10px] lg:text-xs text-slate-400 lg:text-slate-600">{marginPercent.toFixed(0)}%</div>
                          </td>

                          {/* Real-time Stock Badge (High Density Tag Pattern) */}
                          <td role="cell" className={compact ? `${tableCell} xl:text-center` : ''}>
                            <span aria-hidden="true" className={rowLabelClass}>Stock en vivo</span>
                            <div className={`inline-flex flex-col items-start ${compact ? 'xl:items-center' : ''}`}>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] lg:text-xs font-bold ${
                                  isOutOfStock
                                    ? 'bg-rose-100 text-rose-700'
                                    : isLowStock
                                    ? 'bg-amber-100 text-amber-700'
                                    : 'bg-emerald-100 text-emerald-700'
                                }`}
                              >
                                {isOutOfStock ? 'Agotado' : isLowStock ? `${p.stock} ${inventoryMovementUnit(p.talla, p.stock, isFootwear)} (Bajo)` : `${p.stock} ${inventoryMovementUnit(p.talla, p.stock, isFootwear)}`}
                              </span>
                              <span className="text-[9px] lg:text-xs text-slate-400 lg:text-slate-600 mt-0.5">
                                Mínimo: {p.stock_minimo}
                              </span>
                            </div>
                          </td>

                          {/* Action Buttons */}
                          <td role="cell" className={`col-span-2 border-t border-slate-100 pt-2 ${compact ? 'xl:border-0 xl:px-3 xl:py-2.5 xl:text-center' : ''}`}>
                            <div className={`inline-flex flex-wrap items-center gap-1 ${compact ? 'xl:justify-center' : ''}`}>
                              {/* Quick -1 */}
                              <button
                                onClick={() => adjustStock(p.id, -1, `Ajuste rápido manual (-1 ${inventoryMovementUnit(p.talla, 1, isFootwear)})`, 'salida_ajuste')}
                                disabled={p.stock <= 0 || adjustingStockIds.has(activeCompanyId + ':' + p.id)}
                                title={`Restar 1 ${inventoryMovementUnit(p.talla, 1, isFootwear)}`}
                                className="w-6 h-6 flex items-center justify-center rounded bg-slate-50 border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 cursor-pointer shrink-0"
                              >
                                <Minus className="w-3 h-3" />
                              </button>

                              {/* Quick +1 */}
                              <button
                                disabled={adjustingStockIds.has(activeCompanyId + ':' + p.id)}
                                onClick={() => adjustStock(p.id, 1, `Ingreso rápido manual (+1 ${inventoryMovementUnit(p.talla, 1, isFootwear)})`, 'entrada')}
                                title={`Sumar 1 ${inventoryMovementUnit(p.talla, 1, isFootwear)}`}
                                className="w-6 h-6 flex items-center justify-center rounded bg-slate-50 border border-slate-200 text-slate-500 hover:text-emerald-600 hover:bg-slate-100 cursor-pointer shrink-0"
                              >
                                <Plus className="w-3 h-3" />
                              </button>


                              {/* Imprimir Etiqueta (SKU, Descripción y Costo) */}
                              {isFootwear && (

<button
                                onClick={() => handleOpenLabelModal(p)}
                                title="Imprimir etiqueta de producto (SKU, Descripción y Costo)"
                                className="px-2 py-1 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] lg:text-sm font-semibold border border-indigo-200 cursor-pointer transition-colors flex items-center gap-1 shrink-0"
                              >
                                <Tag className="w-3 h-3 text-indigo-600" />
                                <span className="hidden xl:inline">Etiqueta</span>
                              </button>
)}


                              {canPrintProductionLabels && (p.clasificacion_inventario === 'Productos terminados' || p.categoria === 'Productos terminados') && (
                                <button type="button" onClick={()=>setProductionLabelProduct(p)}
                                  className="flex shrink-0 items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] lg:text-sm font-semibold text-indigo-700"
                                  title="Imprimir etiqueta de lote" aria-label="Imprimir etiqueta de lote">
                                  {fitgurtBluetoothLabels ? <Tag className="h-3 w-3" aria-hidden="true" /> : <><Printer className="h-3 w-3" /> Imprimir etiqueta</>}
                                </button>
                              )}
                              {/* Open Movement Modal */}
                              <button
                                onClick={() => handleOpenMovement(p)}
                                title="Movimiento de Lote / Kardex"
                                className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] lg:text-sm font-medium border border-slate-200 cursor-pointer transition-colors shrink-0"
                              >
                                Lote
                              </button>

                              {userRole === 'admin' && (
                                <>
                                  {/* Edit */}
                                  <button
                                    onClick={() => handleOpenEdit(p)}
                                    title={isFootwear ? "Editar calzado" : `Editar ${productLabel.toLowerCase()}`}
                                    className="w-6 h-6 flex items-center justify-center rounded bg-slate-50 border border-slate-200 text-slate-500 hover:text-indigo-600 hover:bg-slate-100 cursor-pointer shrink-0"
                                  >
                                    <Edit2 className="w-3 h-3" />
                                  </button>

                                  {/* Delete */}
                                  <button
                                    onClick={() => {
                                      if (confirm(`¿Retirar ${p.nombre} (${industry.variantLabel} ${p.talla}) del catálogo?`)) {
                                        deleteProduct(p.id);
                                      }
                                    }}
                                    title="Eliminar del catálogo"
                                    className="w-6 h-6 flex items-center justify-center rounded bg-slate-50 border border-slate-200 text-slate-500 hover:text-rose-600 hover:bg-slate-100 cursor-pointer shrink-0"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>

                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>}

        </div>
      )}

      {/* SUBTAB 2: REAL-TIME KARDEX / STOCK MOVEMENTS */}
      {activeSubTab === 'kardex' && (
        <div className="space-y-4">
          
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3 rounded-xl border border-slate-200 shadow-xs">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-indigo-600" />
              <span className="text-xs font-bold text-slate-800">Historial de Operaciones y Movimientos en Vivo</span>
            </div>

            {/* Filter by type */}
            <div className="flex items-center gap-1 text-xs">
              <span className="text-slate-400 mr-1">Filtrar por:</span>
              <button
                onClick={() => setKardexFilterType('todos')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  kardexFilterType === 'todos' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Todos
              </button>
              <button
                onClick={() => setKardexFilterType('entrada')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  kardexFilterType === 'entrada' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Entradas
              </button>
              <button
                onClick={() => setKardexFilterType('venta')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  kardexFilterType === 'venta' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Ventas
              </button>
              <button
                onClick={() => setKardexFilterType('salida_ajuste')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  kardexFilterType === 'salida_ajuste' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Mermas / Ajustes
              </button>
              {movements.some(m => m.tipo === 'consumo_produccion') && <button
                onClick={() => setKardexFilterType('consumo_produccion')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${kardexFilterType === 'consumo_produccion' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'}`}
              >Consumo de producción</button>}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-4">Fecha / Hora</th>
                    <th className="py-3 px-4">{productLabel} & {industry.variantLabel}</th>
                    <th className="py-3 px-3">Tipo de Operación</th>
                    <th className="py-3 px-3 text-center">Variación</th>
                    <th className="py-3 px-3 text-center">Stock (Previo ➔ Nuevo)</th>
                    <th className="py-3 px-4">Motivo / Factura</th>
                    <th className="py-3 px-3">Usuario</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100">
                  {filteredMovements.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        No hay registros de movimientos en esta categoría.
                      </td>
                    </tr>
                  ) : (
                    filteredMovements.map((mov) => {
                      const isPositive = mov.cantidad > 0;
                      return (
                        <tr key={mov.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-3 px-4 font-mono text-slate-500 text-[11px]">
                            {new Date(mov.fecha).toLocaleString('es-VE')}
                          </td>

                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900">{mov.producto_nombre}</div>
                            <div className="text-[10px] text-slate-400 flex items-center gap-1.5">
                              <span className="font-semibold text-indigo-600">{industry.variantLabel}: {mov.talla}</span>
                              <span>•</span>
                              <span>SKU: {mov.sku}</span>
                            </div>
                          </td>

                          <td className="py-3 px-3">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1 ${
                                mov.tipo === 'entrada'
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : mov.tipo === 'venta'
                                  ? 'bg-indigo-100 text-indigo-700'
                                  : mov.tipo === 'devolucion'
                                  ? 'bg-purple-100 text-purple-700'
                                  : 'bg-rose-100 text-rose-700'
                              }`}
                            >
                              {mov.tipo === 'entrada' && <ArrowUpRight className="w-3 h-3" />}
                              {mov.tipo === 'venta' && <ArrowDownRight className="w-3 h-3" />}
                              {(mov.tipo === 'salida_ajuste' || mov.tipo === 'consumo_produccion') && <Minus className="w-3 h-3" />}
                              {mov.tipo === 'devolucion' && <RotateCcw className="w-3 h-3" />}
                              {mov.tipo === 'consumo_produccion' ? 'Consumo de producción' : mov.tipo.replace('_', ' ')}
                            </span>
                          </td>

                          <td className="py-3 px-3 text-center font-mono font-bold">
                            <span className={isPositive ? 'text-emerald-600' : 'text-rose-600'}>
                              {isPositive ? `+${mov.cantidad}` : mov.cantidad} {inventoryMovementUnit(mov.talla, mov.cantidad, isFootwear)}
                            </span>
                          </td>

                          <td className="py-3 px-3 text-center font-mono text-slate-600">
                            <span>{mov.stock_anterior}</span>
                            <span className="text-slate-400 mx-1">➔</span>
                            <span className="font-bold text-slate-900">{mov.stock_nuevo}</span>
                          </td>

                          <td className="py-3 px-4 text-slate-700">
                            {mov.motivo}
                          </td>

                          <td className="py-3 px-3 text-slate-500 text-[11px]">
                            {mov.usuario}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

        </div>
      )}

      {/* SUBTAB 3: CRITICAL REPLENISHMENT ALERTS */}
      {activeSubTab === 'alerts' && (
        <div className="space-y-4">
          <div className="bg-rose-50 border border-rose-200 p-4 rounded-xl flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="font-bold text-sm text-rose-800">
                {isFootwear ? 'Calzados que alcanzaron o cayeron bajo el stock minimo' : 'Articulos que alcanzaron o cayeron bajo el stock minimo'} ({criticalItems.length})
              </h3>
              <p className="text-xs text-rose-600 mt-0.5">
                {isFootwear ? 'Reabastece estos modelos y tallas con prioridad.' : 'Reabastece estos articulos con prioridad.'} Usa Reabastecer +10 para registrar la entrada del lote.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {criticalItems.length === 0 ? (
              <div className="col-span-3 py-12 text-center text-slate-500 bg-white rounded-xl border border-slate-200">
                <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto mb-2" />
                <p className="text-sm font-bold text-slate-900">Todos los productos tienen stock optimo.</p>
                <p className="text-xs text-slate-400 mt-1">Ningun producto se encuentra por debajo de su umbral de seguridad.</p>
              </div>
            ) : (
              criticalItems.map((p) => {
                const isOutOfStock = p.stock === 0;
                return (
                  <div
                    key={p.id}
                    className={`p-4 rounded-xl border bg-white shadow-xs flex flex-col justify-between ${
                      isOutOfStock ? 'border-rose-300 ring-1 ring-rose-300' : 'border-slate-200'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-slate-100 text-slate-700">
                          {industry.variantLabel} {p.talla}
                        </span>
                        <span
                          className={`text-xs font-bold font-mono px-2 py-0.5 rounded ${
                            isOutOfStock
                              ? 'bg-rose-100 text-rose-700 font-bold'
                              : 'bg-amber-100 text-amber-700'
                          }`}
                        >
                          {isOutOfStock ? 'AGOTADO' : `Quedan ${p.stock} ${inventoryMovementUnit(p.talla, p.stock, isFootwear)}`}
                        </span>
                      </div>

                      <h4 className="font-bold text-slate-900 text-sm">{p.nombre}</h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {p.marca} • {p.color} • SKU: {p.sku}
                      </p>

                      <div className="mt-3 p-2.5 rounded-lg bg-slate-50 border border-slate-100 text-xs font-mono flex justify-between">
                        <span className="text-slate-500">Umbral mínimo fijado:</span>
                        <span className="text-slate-900 font-bold">{p.stock_minimo} {stockUnit}</span>
                      </div>
                    </div>

                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center gap-2">
                      <button
                        onClick={() => handleOpenLabelModal(p)}
                        title="Imprimir etiqueta"
                        className="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-semibold rounded-lg text-xs cursor-pointer border border-indigo-200 transition-colors flex items-center gap-1"
                      >
                        <Tag className="w-3.5 h-3.5" />
                        <span>Etiqueta</span>
                      </button>

                      <button
                        onClick={() => handleQuickRestock(p, 10)}
                        className="flex-1 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-lg text-xs flex items-center justify-center gap-1.5 shadow-xs transition-colors cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Reabastecer +10</span>
                      </button>

                      <button
                        onClick={() => handleOpenMovement(p)}
                        className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium rounded-lg text-xs cursor-pointer border border-slate-200 transition-colors"
                      >
                        Lote
                      </button>
                    </div>

                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {isFootwear && userRole === 'admin' && purchasePaymentsCompany === activeCompanyId && purchasePaymentsEnabledCompany===activeCompanyId && (
        <PurchasePaymentsModal key={activeCompanyId} companyId={activeCompanyId} onClose={() => setPurchasePaymentsCompany(null)} onPaid={forceSync}/>
      )}
      {isPurchaseInvoiceOpen && (
        <PurchaseInvoiceScanner
          landedFreightEnabled={isFootwear && userRole === 'admin' && purchasePaymentsEnabledCompany === activeCompanyId}
          onClose={() => setIsPurchaseInvoiceOpen(false)}
          onConfirmed={async () => { await forceSync(); }}
        />
      )}

      {/* Modal: New / Edit Product */}
      <ProductFormModal
        key={activeCompanyId}
        isOpen={isProductModalOpen}
        onClose={() => {
          setIsProductModalOpen(false);
          setShowPhotoFirst(false);
          setIsDuplicatingProduct(false);
          setEditingProduct(null);
          setInitialAiData(null);
          setInitialAiImage(null);
        }}
        editingProduct={editingProduct}
        isDuplicating={isDuplicatingProduct}
        initialAiData={initialAiData}
        initialAiImage={initialAiImage}
        showPhotoFirst={showPhotoFirst}
        onSave={(data) => {
          if (editingProduct && !isDuplicatingProduct) {
            return updateProduct(editingProduct.id, data);
          } else {
            return addProduct(data);
          }
        }}
        onSaveBulk={(bulk) => {
          addProductsBulk(bulk, false);
        }}
      />

      {/* Lexx: asistente universal de recepción de inventario */}
      <AleInventoryAssistant
        isOpen={isAleOpen}
        onClose={() => setIsAleOpen(false)}
        products={products}
        industry={industry.label}
        onReviewProduct={(aiData, img) => {
          setInitialAiData(aiData);
          setInitialAiImage(img);
          setEditingProduct(null);
          setIsAleOpen(false);
          setIsProductModalOpen(true);
        }}
      />

      {/* Modal: Shoe AI Scanner */}
      <ShoeAiScannerModal
        isOpen={isFootwear && isAiScannerOpen}
        onClose={() => setIsAiScannerOpen(false)}
        onSelectForProduct={(aiData, img) => {
          setInitialAiData(aiData);
          setInitialAiImage(img);
          setEditingProduct(null);
          setIsAiScannerOpen(false);
          setIsProductModalOpen(true);
        }}
      />

      {/* Modal: Excel Bulk Inventory Import */}
      <ExcelImportModal
        isOpen={isExcelModalOpen}
        onClose={() => setIsExcelModalOpen(false)}
        onImport={(newProducts, replaceAll) => {
          addProductsBulk(newProducts, replaceAll);
        }}
        onImportSuccess={(newProducts, replaceAll) => {
          addProductsBulk(newProducts, replaceAll);
        }}
      />

      {/* Modal: Stock Movement */}
      <StockMovementModal
        isOpen={isMovementModalOpen}
        onClose={() => setIsMovementModalOpen(false)}
        product={movementTargetProduct}
        isFootwear={isFootwear}
        onConfirm={adjustStock}
      />

      {canPrintProductionLabels && productionLabelProduct && <ProductionLabelModal
        companyId={activeCompanyId} enableBluetooth={fitgurtBluetoothLabels} product={{ id: productionLabelProduct.id, name: productionLabelProduct.nombre }} onClose={()=>setProductionLabelProduct(null)} />}

      {/* Modal: Shoe Label Print (SKU, Description, Cost, Talla Predominante & Tallas Disp.) */}
      <ShoeLabelModal
        isOpen={isLabelModalOpen}
        onClose={() => setIsLabelModalOpen(false)}
        product={labelProduct}
        exchangeRate={exchangeRate}
        allProducts={products}
      />

      {/* Modal: Batch White Studio Background Processing */}
      <BatchWhiteBackgroundModal
        isOpen={isBatchWhiteBgOpen}
        onClose={() => setIsBatchWhiteBgOpen(false)}
      />

    </div>
  );
};


import { isInternalUser } from './domain/internalUser';
import {allowsLexxWorkspace} from './domain/lexxWorkspace';
import { FITGURT_DELIVERY_COMPANY_ID } from './domain/commercialDeliveryDate';
import { hasOrderPickers, isOrderManufacturing } from './domain/orderProducts';
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { hasMakdCreditWorkspace } from './domain/makdCreditCompany';
import { companyRoleDisplay } from './domain/companyRoleDisplay';
import { readWorkspaceResume, rememberWorkspace, workspaceStartTab } from './domain/workspaceResume';
import React, { useCallback, useEffect, useLayoutEffect, useState, lazy, Suspense } from 'react';
import { Camera, Bot, ReceiptText, PackageSearch, ScanBarcode, ChevronUp, X } from 'lucide-react';
import { StoreProvider, useStore } from './context/StoreContext';
import { Sidebar, Header, NavigationTab } from './components/Navbar';
import { CompanyWorkspaceGate } from './components/companies/CompanyWorkspaceGate';
import { CompanyProfileId } from './components/companies/CompanyProfileSelector';
import { FiscalFolder } from './components/fiscal/FiscalFolder';
import { PublicFiscalBoard } from './components/fiscal/PublicFiscalBoard';
import { PushNotificationSettings } from './components/common/PushNotificationSettings';
import { ClinicBilling } from './components/health/ClinicBilling';
import { HealthWorkspace } from './components/health/HealthWorkspace';
import {takeGmailCallback} from './components/collections/LexxGmailInbox';
import { AleAvatar } from './components/inventory/AleAvatar';
import { AleInventoryAssistant } from './components/inventory/AleInventoryAssistant';
import { ShoeAiResult } from './services/aiShoeService';

// Lazy load view components for maximum initial load performance and lightweight bundle
const AccountingFirmDashboard = lazy(() => import('./components/accounting/AccountingFirmDashboard').then((m) => ({ default: m.AccountingFirmDashboard })));
const PointOfSale = lazy(() => import('./components/pos/PointOfSale').then((m) => ({ default: m.PointOfSale })));
const InventoryManager = lazy(() => import('./components/inventory/InventoryManager').then((m) => ({ default: m.InventoryManager })));
const ProductionManager = lazy(() => import('./components/production/ProductionManager').then((m) => ({ default: m.ProductionManager })));
const InventoryMovementReport = lazy(() => import('./components/reports/InventoryMovementReport').then((m) => ({ default: m.InventoryMovementReport })));
import { SalesReports } from './components/reports/SalesReports';
const CashClosure = lazy(() => import('./components/cash/CashClosure').then((m) => ({ default: m.CashClosure })));
const ExpensesManager = lazy(() => import('./components/expenses/ExpensesManager').then((m) => ({ default: m.ExpensesManager })));
const BankReconciliationView = lazy(() => import('./components/banking/BankReconciliationView').then((m) => ({ default: m.BankReconciliationView })));
import { LayawaysManager } from './components/layaways/LayawaysManager';
import { FITGURT_SHELF_COMPANY } from './domain/fitgurtShelfPilot';
import { FitgurtShelfVisits } from './components/shelf/FitgurtShelfVisits';
import { CustomerOrdersManager } from './components/orders/CustomerOrdersManager';
const AccountingManager = lazy(() => import('./components/accounting/AccountingManager').then((m) => ({ default: m.AccountingManager })));
const ReceiptScannerModal = lazy(() => import('./components/expenses/ReceiptScannerModal').then((m) => ({ default: m.ReceiptScannerModal })));
const CompanyAdminPanel = lazy(() => import('./components/admin/CompanyAdminPanel').then((m) => ({ default: m.CompanyAdminPanel })));
const MakdCreditPanel = lazy(() => import('./components/credit/MakdCreditPanel').then(m => ({ default: m.MakdCreditPanel })));
const LexxCollectionsDialog = lazy(() => import('./components/collections/LexxCollectionsDialog').then(m=>({default:m.LexxCollectionsDialog})));
const CollectionsPanel = lazy(() => import('./components/collections/CollectionsPanel').then((m) => ({ default: m.CollectionsPanel })));

function ViewFallback() {
  return (
    <div className="flex flex-col items-center justify-center min-h-[400px] w-full py-12">
      <div className="w-9 h-9 border-3 border-indigo-200 border-t-indigo-600 rounded-full animate-spin mb-4" />
      <p className="text-xs font-semibold text-slate-500 tracking-wide uppercase">Cargando módulo...</p>
    </div>
  );
}

function AppContent() {
  const [activeTab, setActiveTabState] = useState<NavigationTab>(() => localStorage.getItem('nexoss_active_company_industry') === 'health' ? 'health' : 'pos');
  // Escáner de gastos con cámara: se abre desde la barra inferior del teléfono.
  const [scannerSource, setScannerSource] = useState<'mobile'|'lexx'|null>(null);
  const [isGlobalAleOpen, setIsGlobalAleOpen] = useState(false);
  const [isAleMenuOpen, setIsAleMenuOpen] = useState(false);
  const [lexxChatCompany,setLexxChatCompany]=useState('');
  const [lexxGmailReturn,setLexxGmailReturn]=useState<{companyId:string;callback:NonNullable<ReturnType<typeof takeGmailCallback>>}|null>(null);
  const [inventoryAiAction, setInventoryAiAction] = useState<'purchase' | 'product' | null>(null);
  const [pendingAleReview, setPendingAleReview] = useState<{ aiData: ShoeAiResult; image: string } | null>(null);
  const [activeCompanyId, setActiveCompanyId] = useState<CompanyProfileId>(() => localStorage.getItem('nexoss_active_company_id') || '');
  const [selectedCompanyName, setSelectedCompanyName] = useState(() => localStorage.getItem('nexoss_active_company_name') || 'Empresa');
  const [companyRole, setCompanyRole] = useState(() => localStorage.getItem('nexoss_active_company_role') || '');
  const [companyIndustry, setCompanyIndustry] = useState(() => localStorage.getItem('nexoss_active_company_industry') || 'other');
  const [mobileOpen, setMobileOpen] = useState(false);
  const { userRole, currentUser, isAuthLoading, products, criticalStockProducts, logoutUserAction,
    posCatalogProducts, catalogStatus, productImagesReady, syncStatus, setPosCatalogActive, forceSync } = useStore();
  useLayoutEffect(() => {
    setPosCatalogActive(companyIndustry === 'footwear' && activeTab === 'pos');
  }, [activeTab, activeCompanyId, companyIndustry, setPosCatalogActive]);
  const isCompanyAdmin = companyRole === 'owner' || companyRole === 'admin';
  const [shelfAvailability, setShelfAvailability] = useState('');
  const canSeeShelf = activeCompanyId === FITGURT_SHELF_COMPANY && (isCompanyAdmin || (companyRole === 'collector' && shelfAvailability === activeCompanyId));
  useEffect(() => {
    if (activeCompanyId !== FITGURT_SHELF_COMPANY || companyRole !== 'collector') return;
    const ctl = new AbortController();
    fetch('/api/shelf-visits/availability', { signal: ctl.signal, headers: {'X-Company-Id':activeCompanyId} })
      .then(async r => r.ok ? await r.json() : null)
      .then(v => { if(!ctl.signal.aborted) setShelfAvailability(v?.enabled === true ? activeCompanyId : ''); })
      .catch(()=>{if(!ctl.signal.aborted)setShelfAvailability('');});
    return () => ctl.abort();
  }, [activeCompanyId, companyRole, currentUser?.uid]);
  const allowsLexxHere=allowsLexxWorkspace(activeTab);
  useEffect(()=>{
    if(allowsLexxHere)return;
    setIsAleMenuOpen(false);
    setIsGlobalAleOpen(false);
    setScannerSource(source=>source==='lexx'?null:source);
  },[allowsLexxHere]);
  const canUseLexxCollections = isCompanyAdmin && Boolean(activeCompanyId);
  const lexxMode=companyIndustry==='health'?'clinic':companyIndustry==='food_manufacturing'&&activeCompanyId===FITGURT_DELIVERY_COMPANY_ID?'fitgurt':hasMakdCreditWorkspace(activeCompanyId,companyIndustry)?'makd':'commercial';
  useEffect(()=>{setLexxChatCompany('');setLexxGmailReturn(null);},[activeCompanyId,companyRole]);
  useEffect(()=>{
    if(!allowsLexxHere||isAuthLoading||!currentUser||companyRole!=='owner'||!activeCompanyId)return;
    const callback=takeGmailCallback(activeCompanyId);
    if(callback){setLexxGmailReturn({companyId:activeCompanyId,callback});setLexxChatCompany(activeCompanyId);}
  },[activeCompanyId,companyRole,isAuthLoading,currentUser,allowsLexxHere]);
  // MAKD SHOP no utiliza el flujo de cobranza/supervisión de anaqueles.
  // La restricción es de presentación y navegación para esta empresa únicamente.
  const isMakdCompany = selectedCompanyName.toLowerCase().includes('makd');
  const isMakdCreditCompany = hasMakdCreditWorkspace(activeCompanyId, companyIndustry);
  const canUseClinicBilling = companyIndustry === 'health' && (isCompanyAdmin || companyRole === 'cashier');
  const isClinicStaff = isCompanyAdmin || companyRole === 'doctor';
  // Producción y trazabilidad solo corresponden a empresas que transforman/fabrican productos.
  const isManufacturingIndustry = companyIndustry === 'manufacturing' || companyIndustry === 'food_manufacturing';
  const [orderAvailability,setOrderAvailability]=useState('');
  const canPickOrders=hasOrderPickers(activeCompanyId,companyIndustry,orderAvailability===activeCompanyId);
  const showCustomerOrders=canPickOrders || selectedCompanyName.toLowerCase().includes('macizo');
  useEffect(()=>{
    if(!activeCompanyId||!isCompanyAdmin||hasOrderPickers(activeCompanyId)||!isOrderManufacturing(companyIndustry))return;
    const abort=new AbortController();
    void fetch('/api/customer-orders/availability',{signal:abort.signal,headers:{'X-Company-Id':activeCompanyId}})
      .then(async r=>r.ok?await r.json():null).then(body=>{if(!abort.signal.aborted)setOrderAvailability(body?.enabled===true?activeCompanyId:'');}).catch(()=>{if(!abort.signal.aborted)setOrderAvailability('');});
    return()=>abort.abort();
  },[activeCompanyId,isCompanyAdmin,companyIndustry]);

  // Al entrar a una empresa, el servidor arma el ciclo de recordatorios aunque
  // el usuario no abra manualmente el módulo de cobranza.
  useEffect(() => {
    if (!activeCompanyId || isMakdCompany || !['owner', 'admin', 'collector'].includes(companyRole)) return;
    void fetch('/api/collections/tasks').catch(() => undefined);
  }, [activeCompanyId, companyRole, isMakdCompany]);
  useEffect(() => {
    const syncRole = () => {
      setActiveCompanyId(localStorage.getItem('nexoss_active_company_id') || '');
      setCompanyRole(localStorage.getItem('nexoss_active_company_role') || '');
      setCompanyIndustry(localStorage.getItem('nexoss_active_company_industry') || 'other');
    };
    window.addEventListener('nexoss:company-selected', syncRole);
    return () => window.removeEventListener('nexoss:company-selected', syncRole);
  }, []);
  useEffect(() => {
    const syncCompanyName = () => {
      setSelectedCompanyName(localStorage.getItem('nexoss_active_company_name') || 'Empresa');
      const industry = localStorage.getItem('nexoss_active_company_industry') || 'other';
      setCompanyIndustry(industry);
    };
    window.addEventListener('nexoss:company-profile-updated', syncCompanyName);
    return () => window.removeEventListener('nexoss:company-profile-updated', syncCompanyName);
  }, []);
  useEffect(() => {
    if ((userRole === 'cajera' || !isCompanyAdmin) && activeTab === 'admin') setActiveTabState(companyIndustry === 'health' ? 'health' : 'pos');
    if (activeTab === 'credit' && (!isCompanyAdmin || companyIndustry === 'health')) { setActiveTabState(companyIndustry === 'health' ? 'health' : 'pos'); return; }
    if (!isManufacturingIndustry && activeTab === 'production') setActiveTabState('pos');
    if (isMakdCompany && activeTab === 'firmaContable') setActiveTabState('pos');
    if (companyIndustry === 'health' && companyRole === 'cashier' && activeTab !== 'clinicBilling' && activeTab !== 'pos') { setActiveTabState('clinicBilling'); return; }
    if (activeTab === 'clinicBilling' && !canUseClinicBilling) { setActiveTabState(companyIndustry === 'health' ? 'health' : 'pos'); return; }
    if (activeTab === 'clinicBilling') return;
    if (((userRole === 'cajera' && !['doctor', 'collector'].includes(companyRole)) || companyRole === 'cashier') && activeTab !== 'pos' && activeTab !== 'fiscal' && activeTab !== 'collections') setActiveTabState('pos');
    if (activeTab === 'health' && companyIndustry === 'health' && !isClinicStaff) setActiveTabState('pos');
  }, [userRole, companyRole, isCompanyAdmin, isClinicStaff, canUseClinicBilling, isManufacturingIndustry, companyIndustry, activeTab, isMakdCompany]);
  const uid = currentUser?.uid || '';
  const [lexxVisibility, setLexxVisibility] = useState<{uid:string;hidden:boolean}|null>(null);
  const lexxPreferenceKey = 'nexoss:lexx-launcher:hidden:' + uid;
  const lexxHidden = lexxVisibility?.uid === uid ? lexxVisibility.hidden : (() => {
    if (!uid) return false;
    try { return localStorage.getItem(lexxPreferenceKey) === '1'; } catch { return false; }
  })();
  const canSeeLexx = allowsLexxHere && (companyIndustry !== 'health' || isCompanyAdmin);
  function setLexxHidden(hidden:boolean) {
    setIsAleMenuOpen(false);
    setLexxVisibility({uid,hidden});
    if (uid) {
      try {
        if (hidden) localStorage.setItem(lexxPreferenceKey, '1');
        else localStorage.removeItem(lexxPreferenceKey);
      } catch { /* Keep the preference for this session when storage is unavailable. */ }
    }
  }
  const setActiveTab = (tab: NavigationTab) => {
    const allowed = workspaceStartTab(companyIndustry, companyRole, selectedCompanyName, userRole, tab);
    setActiveTabState(tab);
    if ((currentUser?.emailVerified || isInternalUser(currentUser)) && localStorage.getItem('nexoss_active_company_id') === activeCompanyId) {
      rememberWorkspace(uid, activeCompanyId, allowed);
    }
  };
  const activateWorkspace = useCallback((companyId: string, role: string, restoring = false) => {
    setIsGlobalAleOpen(false);
    setPendingAleReview(null);
    setInventoryAiAction(null);
    setActiveCompanyId(companyId);
    setCompanyRole(role);
    const name = localStorage.getItem('nexoss_active_company_name') || 'Empresa';
    const industry = localStorage.getItem('nexoss_active_company_industry') || 'other';
    setSelectedCompanyName(name);
    setCompanyIndustry(industry);
    const resume = restoring ? readWorkspaceResume(uid) : null;
    const tab = workspaceStartTab(industry, role, name, userRole, resume?.companyId === companyId ? resume.tab : undefined);
    setActiveTabState(tab);
    rememberWorkspace(uid, companyId, tab);
  }, [uid, userRole]);
  const handleCompanySelect = (companyId: string) =>
    activateWorkspace(companyId, localStorage.getItem('nexoss_active_company_role') || '');

  return (
    <CompanyWorkspaceGate user={currentUser} loading={isAuthLoading} onTenantSelected={activateWorkspace} onLogout={logoutUserAction}>
    <div className="nx-workspace-type flex min-h-screen bg-slate-50 font-sans text-slate-900 selection:bg-indigo-500 selection:text-white">
      
      {/* High Density Slate-900 Sidebar */}
      <Sidebar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        mobileOpen={mobileOpen}
        setMobileOpen={setMobileOpen}
        isCompanyAdmin={isCompanyAdmin}
        isHealthIndustry={companyIndustry === 'health'}
        companyRole={companyRole}
        isManufacturingIndustry={isManufacturingIndustry}
        companyName={selectedCompanyName}
        isMakdCompany={isMakdCompany}
        customerOrders={showCustomerOrders}
        shelfVisits={canSeeShelf}
        onShowLexx={canSeeLexx && lexxHidden ? () => setLexxHidden(false) : undefined}
      />

      {/* Main Content Area */}
      <div className={`flex-1 flex flex-col min-w-0 bg-slate-50 text-slate-900 ${activeTab === 'pos' ? 'h-dvh min-h-0' : 'min-h-screen'}`}>
        
        {/* High Density White Top Header with Live Revenue */}
        {isCompanyAdmin && <PushNotificationSettings key={activeCompanyId} mode="prompt" />}

        <Header
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          onToggleMobile={() => setMobileOpen(!mobileOpen)}
          activeCompanyId={activeCompanyId}
          activeCompanyName={selectedCompanyName}
          companyRole={companyRole}
          onSelectCompany={handleCompanySelect}
          isCompanyAdmin={isCompanyAdmin}
          commercialCredit={companyIndustry !== 'health'}
          customerOrders={showCustomerOrders}
        />

        {/* Dynamic Page Views with Suspense */}
        <main data-billing-screen={activeTab === 'pos' || activeTab === 'clinicBilling' ? '' : undefined} className={`flex-1 overflow-y-auto pb-24 lg:pb-6 ${activeTab === 'pos' ? 'min-h-0 px-0 pt-0' : activeTab === 'reports' ? 'p-0' : 'p-3 sm:p-6'}`}>
          <Suspense fallback={<ViewFallback />}>
            {activeTab === 'pos' && <PointOfSale key={activeCompanyId} industryTemplate={companyIndustry} isMakdCompany={isMakdCompany} onNavigateToLayaways={isCompanyAdmin ? () => setActiveTab(isMakdCreditCompany ? 'credit' : 'layaways') : undefined} />}
            {activeTab === 'inventory' && ((companyIndustry === 'footwear' && !productImagesReady)
              ? <div role="status" className="space-y-2 p-4 text-slate-600">{catalogStatus === 'error' || syncStatus === 'error'
                ? <><p>No se pudo cargar el inventario.</p><button type="button" className="font-semibold text-indigo-700 underline" onClick={() => void forceSync()}>Reintentar</button></>
                : 'Cargando inventario…'}</div>
              : <InventoryManager key={activeCompanyId} groupShoeModels={isMakdCompany} canPrintProductionLabels={isCompanyAdmin && companyIndustry === 'food_manufacturing'} pendingAleReview={pendingAleReview} onAleReviewHandled={() => setPendingAleReview(null)} inventoryAiAction={inventoryAiAction} onInventoryAiActionHandled={() => setInventoryAiAction(null)} />)}
            {activeTab === 'production' && isCompanyAdmin && isManufacturingIndustry && <ProductionManager key={activeCompanyId} companyId={activeCompanyId} canRelease={companyRole === 'owner'} />}
            {activeTab === 'inventoryReport' && <InventoryMovementReport />}
            {activeTab === 'credit' && isCompanyAdmin && companyIndustry !== 'health' &&
              <MakdCreditPanel key={activeCompanyId} companyId={activeCompanyId} canCollect={isMakdCreditCompany}
                onOpenCollections={isMakdCompany ? undefined : () => setActiveTab('collections')} />}
            {activeTab === 'layaways' && (showCustomerOrders ? <CustomerOrdersManager key={activeCompanyId} companyId={activeCompanyId} companyName={selectedCompanyName} canPick={canPickOrders} /> : <LayawaysManager />)}
                    {activeTab === 'reports' && <SalesReports />}
            {activeTab === 'cash' && <CashClosure />}
            {activeTab === 'expenses' && <ExpensesManager isManufacturingIndustry={isManufacturingIndustry} />}
            {activeTab === 'conciliacion' && <BankReconciliationView key={activeCompanyId} quotaPilot={isMakdCreditCompany} canLinkQuota={isMakdCreditCompany && isCompanyAdmin} posCloseRole={isMakdCreditCompany && isCompanyAdmin ? companyRole : ''} posCloseIndustry={companyIndustry} />}
            {activeTab === 'contabilidad' && (companyIndustry === 'health' ? isCompanyAdmin : userRole === 'admin') && <AccountingManager />}
            {activeTab === 'admin' && isCompanyAdmin && <CompanyAdminPanel companyId={activeCompanyId} />}
            {activeTab === 'shelfVisits' && canSeeShelf && <FitgurtShelfVisits key={activeCompanyId} companyId={activeCompanyId} />}
            {activeTab === 'collections' && !isMakdCompany && <CollectionsPanel key={activeCompanyId} companyId={activeCompanyId} role={companyRole} />}
            {activeTab === 'firmaContable' && isCompanyAdmin && !isMakdCompany && <AccountingFirmDashboard companyId={activeCompanyId} companyName={selectedCompanyName} onOpenBilling={() => setActiveTab('pos')} onOpenAccounting={() => setActiveTab('contabilidad')} />}
            {activeTab === 'fiscal' && <FiscalFolder key={activeCompanyId} companyId={activeCompanyId} companyName={selectedCompanyName} />}
            {activeTab === 'clinicBilling' && canUseClinicBilling && activeCompanyId && <ClinicBilling key={activeCompanyId} companyId={activeCompanyId} canConfigure={isCompanyAdmin} />}
            {activeTab === 'health' && companyIndustry === 'health' && isClinicStaff && <HealthWorkspace key={activeCompanyId} canManagePayments={isCompanyAdmin} canManageInventory={isCompanyAdmin} companyName={selectedCompanyName} companyId={activeCompanyId} isDoctor={companyRole === 'doctor'} />}
          </Suspense>
        </main>

        {/* Lexx · centro de herramientas inteligentes */}
        {canSeeLexx && !lexxHidden && <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[80] flex min-w-0 flex-col items-end gap-3 pl-[calc(1rem+env(safe-area-inset-left,0px))] pr-[calc(1rem+env(safe-area-inset-right,0px))] lg:inset-x-auto lg:right-5 lg:bottom-7 lg:w-[21rem] lg:p-0">
          {isAleMenuOpen && <section role="menu" aria-label="Herramientas de Lexx" className="pointer-events-auto w-full max-w-[21rem] rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl shadow-slate-900/20">
            <div className="flex items-center justify-between px-1 pb-2">
              <div>
                <p className="text-sm font-extrabold text-slate-900">¿Qué necesitas hacer?</p>
                <p className="text-[11px] text-slate-500">Hola, soy Lexx, tu asistente de NEXOSS</p>
              </div>
              <span className="rounded-full bg-cyan-50 px-2 py-1 text-[10px] font-bold text-cyan-800">Lexx · IA</span>
            </div>
            <div className="space-y-1">
              {canUseLexxCollections&&<button role="menuitem" type="button" onClick={()=>{setIsAleMenuOpen(false);setLexxChatCompany(activeCompanyId);}} className="flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-indigo-50">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-50 text-cyan-800"><Bot className="h-5 w-5"/></span>
                <span><span className="block text-sm font-bold text-slate-800">Hablar con Lexx</span><span className="block text-[11px] text-slate-500">Consultar facturas y adjuntar comprobantes de pago</span></span>
              </button>}
              <button role="menuitem" type="button" onClick={() => { setIsAleMenuOpen(false); setScannerSource('lexx'); }} className="flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-indigo-50 transition">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-50 text-rose-600"><ReceiptText className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-slate-800">Registrar gasto con IA</span><span className="block text-[11px] text-slate-500">Leer factura o comprobante y preparar el gasto</span></span>
              </button>
              <button role="menuitem" type="button" onClick={() => { setIsAleMenuOpen(false); setIsGlobalAleOpen(true); }} className="flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-indigo-50 transition">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700"><PackageSearch className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-slate-800">Analizar inventario con Lexx</span><span className="block text-[11px] text-slate-500">Reconocer productos a partir de fotografías</span></span>
              </button>
              <button role="menuitem" type="button" onClick={() => { setIsAleMenuOpen(false); setInventoryAiAction('purchase'); setActiveTab('inventory'); }} className="flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-indigo-50 transition">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><ReceiptText className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-slate-800">Escanear factura de compra</span><span className="block text-[11px] text-slate-500">Extraer productos, costos y datos del proveedor</span></span>
              </button>
              <button role="menuitem" type="button" onClick={() => { setIsAleMenuOpen(false); setInventoryAiAction('product'); setActiveTab('inventory'); }} className="flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-indigo-50 transition">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-700"><ScanBarcode className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-slate-800">Identificar producto por foto</span><span className="block text-[11px] text-slate-500">Detectar marca, modelo y características</span></span>
              </button>
            </div>
          </section>}
          <div className="flex items-start gap-1">
          <button
            type="button"
            onClick={() => setLexxHidden(true)}
            aria-label="Ocultar Lexx"
            title="Ocultar Lexx. Puedes volver a mostrarlo desde el menú."
            className="pointer-events-auto grid h-11 w-11 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
          >
            <span className="grid h-7 w-7 place-items-center rounded-full border border-slate-300 bg-white text-slate-700 shadow hover:bg-slate-100">
              <X aria-hidden="true" className="h-4 w-4" />
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (companyIndustry === 'health' && !isCompanyAdmin) return;
              setIsAleMenuOpen((open) => !open);
            }}
            aria-label={isAleMenuOpen ? 'Cerrar menú de Lexx' : 'Abrir menú de Lexx'}
            aria-expanded={isAleMenuOpen}
            title="Elegir herramienta de Lexx"
            className="pointer-events-auto group relative flex flex-col items-center gap-1.5 rounded-full border-0 bg-transparent p-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 focus-visible:ring-offset-4"
          >
            <span className="absolute inset-0 rounded-full bg-cyan-400/15 blur-xl scale-125 group-hover:bg-cyan-300/25 transition-colors" />
            {isAleMenuOpen ? <span className="relative flex h-14 w-14 items-center justify-center rounded-full bg-slate-900 text-white shadow-lg ring-2 ring-cyan-300"><X className="h-6 w-6" /></span> : <AleAvatar size="md" className="transition-transform duration-300 motion-safe:lg:group-hover:scale-110 motion-safe:lg:group-hover:-translate-y-1" />}
            <span className="relative text-[10px] font-extrabold tracking-[0.18em] text-slate-700 drop-shadow-sm">Lexx</span>
            {!isAleMenuOpen && <span className="absolute top-0 right-0 h-2.5 w-2.5 rounded-full bg-emerald-400 ring-2 ring-white" />}
          </button>
          </div>
        </div>}
        {canUseLexxCollections&&lexxChatCompany===activeCompanyId&&<Suspense fallback={null}><LexxCollectionsDialog key={activeCompanyId} companyId={activeCompanyId} companyName={selectedCompanyName} mode={lexxMode} visible={allowsLexxHere} gmailCallback={lexxGmailReturn?.companyId===activeCompanyId?lexxGmailReturn.callback:null} onOpenLedger={(cashea)=>{setLexxChatCompany('');setActiveTab(cashea?'conciliacion':lexxMode==='clinic'?'clinicBilling':lexxMode==='fitgurt'?'collections':'credit');}} onClose={()=>{setLexxChatCompany('');setLexxGmailReturn(null);}}/></Suspense>}
        {!(companyIndustry === 'health' && !isCompanyAdmin) && <AleInventoryAssistant
          key={activeCompanyId}
          isOpen={allowsLexxHere && isGlobalAleOpen}
          onClose={() => setIsGlobalAleOpen(false)}
          products={products}
          industry={companyIndustry}
          onReviewProduct={(aiData, image) => {
            setPendingAleReview({ aiData, image });
            setIsGlobalAleOpen(false);
            setActiveTab('inventory');
          }}
        />}

        {/* Mobile Bottom Navigation Bar (Phone Adaptability) */}
        <nav aria-label="Navegación Móvil" className="lg:hidden fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-md border-t border-slate-200 z-40 flex items-center justify-around px-2 py-1.5 shadow-lg shadow-slate-900/10">
          <button
            onClick={() => setActiveTab('pos')}
            className={`flex flex-col items-center justify-center py-1 px-1 rounded-xl transition cursor-pointer min-w-0 flex-1 ${
              activeTab === 'pos' ? 'text-indigo-600 font-bold' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <div className={`p-1 rounded-lg ${activeTab === 'pos' ? 'bg-indigo-50' : ''}`}>
              <span className="text-lg">🛒</span>
            </div>
            <span className="text-[10px] tracking-tight mt-0.5 font-bold">Ventas</span>
          </button>

          {isCompanyAdmin && <button
            onClick={() => setActiveTab('admin')}
            className={`flex flex-col items-center justify-center py-1 px-1 rounded-xl transition cursor-pointer min-w-0 flex-1 ${
              activeTab === 'admin' ? 'text-indigo-600 font-bold' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <div className={`p-1 rounded-lg ${activeTab === 'admin' ? 'bg-indigo-50' : ''}`}>
              <span className="text-lg">⚙️</span>
            </div>
            <span className="text-[10px] tracking-tight mt-0.5 font-bold">Admin</span>
          </button>}

          {userRole === 'admin' && <button
            onClick={() => setActiveTab('inventory')}
            className={`relative flex flex-col items-center justify-center py-1 px-1 rounded-xl transition cursor-pointer min-w-0 flex-1 ${
              activeTab === 'inventory' ? 'text-indigo-600 font-bold' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <div className={`p-1 rounded-lg ${activeTab === 'inventory' ? 'bg-indigo-50' : ''}`}>
              <span className="text-lg">📦</span>
            </div>
            <span className="text-[10px] tracking-tight mt-0.5 font-bold">Inventario</span>
            {criticalStockProducts.length > 0 && (
              <span className="absolute top-1 right-2 w-2 h-2 rounded-full bg-rose-500 ring-2 ring-white"></span>
            )}
          </button>}

          {isCompanyAdmin && companyIndustry !== 'health' && <button
            onClick={() => setActiveTab('credit')}
            className={`flex flex-col items-center justify-center py-1 px-1 rounded-xl transition cursor-pointer min-w-0 flex-1 ${
              activeTab === 'credit' ? 'text-indigo-600 font-bold' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <div className={`p-1 rounded-lg ${activeTab === 'credit' ? 'bg-indigo-50' : ''}`}>
              <span className="text-lg">🔖</span>
            </div>
            <span className="text-[10px] tracking-tight mt-0.5 font-bold">Crédito</span>
          </button>}

          {userRole !== 'cajera' && <button
            onClick={() => setScannerSource('mobile')}
            aria-label="Registrar gasto con la cámara"
            className="flex min-w-0 flex-1 flex-col items-center justify-center rounded-xl px-1 py-1 text-slate-500 transition cursor-pointer"
          >
            <span className="-mt-6 flex h-12 w-12 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg shadow-indigo-300 ring-4 ring-white">
              <Camera className="h-6 w-6" />
            </span>
            <span className="mt-0.5 text-[10px] font-bold tracking-tight text-indigo-700">Gastos</span>
          </button>}

          {userRole === 'admin' && <button
            onClick={() => setActiveTab('reports')}
            className={`flex flex-col items-center justify-center py-1 px-1 rounded-xl transition cursor-pointer min-w-0 flex-1 ${
              activeTab === 'reports' ? 'text-indigo-600 font-bold' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <div className={`p-1 rounded-lg ${activeTab === 'reports' ? 'bg-indigo-50' : ''}`}>
              <span className="text-lg">📊</span>
            </div>
            <span className="text-[10px] tracking-tight mt-0.5 font-bold">Reportes</span>
          </button>}

          {userRole === 'admin' && <button
            onClick={() => setMobileOpen(true)}
            className="flex flex-col items-center justify-center py-1 px-1 rounded-xl text-slate-500 hover:text-slate-800 transition cursor-pointer min-w-0 flex-1"
          >
            <div className="p-1 rounded-lg">
              <span className="text-lg">☰</span>
            </div>
            <span className="text-[10px] tracking-tight mt-0.5 font-bold">Menú</span>
          </button>}
        </nav>

        {(scannerSource==='mobile'||(scannerSource==='lexx'&&allowsLexxHere)) && <Suspense fallback={null}><ReceiptScannerModal isOpen onClose={() => setScannerSource(null)} /></Suspense>}

        {/* High Density Sub-Footer (matching Design HTML) */}
        <footer className="hidden lg:flex h-10 bg-slate-50 border-t border-slate-200 items-center justify-between px-4 sm:px-6 text-[10px] text-slate-400 shrink-0">
          <div className="flex items-center space-x-3 sm:space-x-4">
            <span className="font-semibold text-slate-600">NEXOSS</span>
            {isCompanyAdmin && <>
              {import.meta.env.DEV && <><span className="hidden sm:inline">•</span><span>Entorno local</span></>}
              <span className="hidden sm:inline">•</span>
              <span>Stock Crítico: <strong className={criticalStockProducts.length > 0 ? 'text-rose-600 font-bold' : 'text-emerald-600 font-bold'}>{criticalStockProducts.length}</strong></span>
            </>}
          </div>

          <div className="flex items-center space-x-3 text-slate-500">
            {isCompanyAdmin && <span>Catálogo: <strong className="text-slate-700">{catalogStatus === 'loading' ? 'Cargando…' : catalogStatus === 'error' ? 'No disponible' : (posCatalogProducts ?? products).length}</strong>{catalogStatus === 'ready' ? ' modelos' : ''}</span>}
            <span>•</span>
            <span className="uppercase font-bold text-indigo-600">{companyRoleDisplay(companyRole).badge}</span>
          </div>
        </footer>

      </div>

    </div>
    </CompanyWorkspaceGate>
  );
}

function PrivateApp() {
  return (
    <StoreProvider>
      <AppContent />
    </StoreProvider>
  );
}

export default function App() {
  const publicBoardPath = /^\/cartelera\/([0-9a-f-]{36})\/([0-9a-f]{64})\/?$/i.exec(window.location.pathname);
  if (publicBoardPath) return <PublicFiscalBoard companyId={publicBoardPath[1]} token={publicBoardPath[2]} />;
  return <PrivateApp />;
}

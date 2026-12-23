import { companyBdvVerificationAvailable, resolveCompanyPaymentProcesses, type CompanyPaymentProcesses } from '../../src/domain/companyPaymentProcesses.ts';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { FirebaseAuthenticatedRequest } from '../auth/firebaseAuth.ts';
import { LocalPlatformStore, hasActiveSubscription, type MembershipRole } from './platformStore.ts';
import { resolveIndustryTemplate } from '../../src/domain/companyIndustries.ts';
import { DEFAULT_COLLECTOR_PERMISSIONS, resolveAuthorizedTenant, TenantResolutionError, type TenantRepository, type TenantSecretProvider } from './tenantResolver.ts';

export interface TenantStorageContext {
  /** Optional only for legacy test/context adapters; production middleware always supplies the verified platform ID. */
  platformUserId?: string;
  companyId: string;
  uid: string;
  role: MembershipRole;
  collectorPermissions?: import('./tenantResolver.ts').CollectorPermissions;
  industryTemplate: ReturnType<typeof resolveIndustryTemplate>;
  healthSpecialty?: 'dentistry';
  paymentProcesses?: CompanyPaymentProcesses;
  bdvVerificationAvailable?: boolean;
  companySlug?: string;
  connectionString?: string;
  maxProducts?: number;
  inventoryCategories?: string[];
}
export const tenantStorageContext = new AsyncLocalStorage<TenantStorageContext>();
export interface TenantAuthenticatedRequest extends FirebaseAuthenticatedRequest { tenant?: TenantStorageContext; }

/** Módulo del plan que habilita cada grupo de rutas (la primera coincidencia gana). */
const MODULE_BY_ROUTE: Array<{ module: string; route: RegExp }> = [
  { module: 'accounting', route: /^\/accounting/ },
  { module: 'pos', route: /^\/(?:sales|layaways|bdv|pos|invoices|contacts)(?:\/|$)/ },
  { module: 'inventory', route: /^\/(?:products|movements|catalog|ai|production)(?:\/|$)/ },
  { module: 'reports', route: /^\/(?:expenses|closures|bank-reconciliations|reports)(?:\/|$)/ },
];

/** Rutas que solo pueden usar owner y admin, sin importar el rol. */
const OWNER_ONLY_ROUTES = /^\/db(?:\/|$)/;

interface RequestInfo {
  method: string;
  route: string;
  readOnly: boolean;
  /** Valor de `tipo` en el query (lecturas) o en el cuerpo (escrituras). */
  contactType: string;
}

interface AllowRule {
  /** 'read' = GET/HEAD; 'write' = cualquier otro método; o una lista de métodos exactos. */
  methods: 'read' | 'write' | string[];
  route: RegExp;
  when?: (request: RequestInfo) => boolean;
}

interface RolePolicy {
  /** Acceso total. */
  all?: boolean;
  /** Puede leer cualquier ruta. */
  readAny?: boolean;
  /** Puede escribir en cualquier ruta salvo estas. */
  writeExcept?: RegExp;
  /** Permisos puntuales adicionales. */
  allow?: AllowRule[];
}

const isCustomerContact = (request: RequestInfo) => request.route === '/contacts' && request.contactType === 'cliente';

/** Tabla de permisos: para agregar o cambiar un rol se edita aquí, no la lógica. */
const ROLE_POLICY: Record<MembershipRole, RolePolicy> = {
  owner: { all: true },
  admin: { all: true },
  auditor: { readAny: true },
  accountant: {
    readAny: true,
    allow: [{ methods: ['POST', 'DELETE'], route: /^\/accounting\/journal(?:\/[^/]+)?$/ }],
  },
  supervisor: {
    readAny: true,
    writeExcept: /^\/(?:db(?:\/|$)|catalog(?:\/|$)|store\/sync$|accounting(?:\/|$))/,
  },
  doctor: {
    allow: [
      { methods: ['GET'], route: /^\/health\/billing\/settings$/ },
      { methods: ['POST'], route: /^\/health\/billing\/patients\/[^/]+\/quotes$/ },
      { methods: 'read', route: /^\/company\/identity$/ },
      { methods: 'read', route: /^\/health\/(?:patients(?:\/[^/]+\/record)?|providers|appointment-requests|blog)$/ },
      { methods: 'read', route: /^\/health\/(?:professional-profile|dental-catalog|medication-catalog)$/ },
      { methods: 'read', route: /^\/health\/patients\/[^/]+\/(?:odontogram|dental-evaluation|(?:dental-studies|medical-attachments)(?:\/[^/]+\/file)?)$/ },
      { methods: ['POST'], route: /^\/health\/patients\/[^/]+\/(?:odontogram|dental-evaluation|dental-studies|medical-attachments)$/ },
      { methods: ['PUT'], route: /^\/health\/professional-profile$/ },
      { methods: ['POST'], route: /^\/health\/medication-catalog$/ },
      { methods: ['PATCH'], route: /^\/health\/medication-catalog\/[^/]+\/archive$/ },
      { methods: ['PATCH'], route: /^\/health\/patients\/[^/]+\/(?:clinical-history|reports\/[^/]+)$/ },
      { methods: 'write', route: /^\/health\/(?:patients(?:\/[^/]+\/(?:appointments|consultations|prescriptions|exam-orders|reports|aesthetic-histories))?|appointment-requests(?:\/[^/]+)?)$/ },
    ],
  },
  collector: {
    allow: [
      { methods: 'read', route: /^\/(?:collections\/(?:tasks|assignments|visits)|push)(?:\/|$)/ },
      { methods: 'write', route: /^\/(?:collections\/payments|push\/(?:subscribe|unsubscribe|test))(?:\/|$)/ },
    ],
  },
  cashier: {
    allow: [
      { methods: ['GET'], route: /^\/health\/billing\/(?:queue|fee-professional-options|charges\/[^/]+\/receipts)$/ },
      { methods: ['POST'], route: /^\/health\/billing\/charges\/[^/]+\/(?:issue|receipts)$/ },
      { methods: 'read', route: /^\/pos\/(?:state|version|catalog(?:\/[^/]+\/photo)?)$/ },
      { methods: ['GET','PUT'], route: /^\/pos\/vat-agent$/ },
      { methods: 'read', route: /^\/company\/identity$/ },
      { methods: 'read', route: /^\/company\/(?:invoice-layout|payment-processes)$/ },
      { methods: 'read', route: /^\/sales$/ },
      { methods: 'read', route: /^\/contacts$/, when: isCustomerContact },
      { methods: ['POST'], route: /^\/sales$/ },
      { methods: ['POST'], route: /^\/invoices\/next$/ },
      { methods: ['POST'], route: /^\/bdv\/verificar$/ },
      { methods: 'write', route: /^\/contacts$/, when: isCustomerContact },
    ],
  },
};

function ruleApplies(rule: AllowRule, request: RequestInfo): boolean {
  const methodOk = rule.methods === 'read' ? request.readOnly
    : rule.methods === 'write' ? !request.readOnly
    : rule.methods.includes(request.method);
  return methodOk && rule.route.test(request.route) && (rule.when ? rule.when(request) : true);
}

export function isRoleAllowed(role: MembershipRole, request: RequestInfo): boolean {
  const policy = ROLE_POLICY[role];
  if (!policy) return false;
  if (policy.all) return true;
  if (policy.readAny && request.readOnly) return true;
  if (policy.writeExcept && !request.readOnly && !policy.writeExcept.test(request.route)) return true;
  return (policy.allow ?? []).some((rule) => ruleApplies(rule, request));
}

export function normalizeApiRoute(originalUrl: string): string {
  return (originalUrl.split('?')[0] || '/')
    .toLowerCase()
    .replace(/^\/api(?=\/|$)/, '')
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '') || '/';
}

function checkTenantPermissions(
  req: Request,
  res: Response,
  role: MembershipRole,
  modules: string[],
  industryTemplate: ReturnType<typeof resolveIndustryTemplate>,
  collectorPermissions?: import('./tenantResolver.ts').CollectorPermissions,
  paymentProcesses?: CompanyPaymentProcesses,
  bdvVerificationAvailable?: boolean,
): boolean {
  const method = req.method.toUpperCase();
  const route = normalizeApiRoute(req.originalUrl);
  const readOnly = method === 'GET' || method === 'HEAD';

  // Disable new verification requests and do not expose global receiver
  // configuration for a tenant whose process is unavailable. Historical verification
  // logs remain readable according to the existing role policy.
  if ((route === '/bdv/verificar' && !readOnly || route === '/bdv/status') &&
      (bdvVerificationAvailable === false || !resolveCompanyPaymentProcesses(paymentProcesses).bdvVerification)) {
    res.status(403).json({ aprobado: false, error: 'La verificación de Pago Móvil no está habilitada o conectada para esta empresa.' });
    return false;
  }
  const moduleName = MODULE_BY_ROUTE.find((entry) => entry.route.test(route))?.module ?? null;
  if (moduleName && !modules.includes(moduleName)) {
    res.status(403).json({ error: 'El módulo no está incluido en el plan de la empresa.' });
    return false;
  }

  // Estos flujos contienen lógica de calzado (tallas, apartados y análisis de
  // zapatos). La autorización se aplica en el servidor aunque se invoque la API
  // directamente, sin depender de que la interfaz oculte el módulo.
  const footwearOnlyRoute = /^\/(?:layaways(?:\/|$)|(?:ai\/)?(?:analyze-shoe|shoe-ai|shoe)(?:\/|$))/;
  const healthOnlyRoute = /^\/health(?:\/|$)/;
  if (healthOnlyRoute.test(route) && industryTemplate !== 'health') {
    res.status(403).json({ error: 'Las funciones clínicas solo están habilitadas para empresas del sector salud.' });
    return false;
  }
  if (footwearOnlyRoute.test(route) && industryTemplate !== 'footwear') {
    res.status(403).json({ error: 'Esta función solo está habilitada para empresas de calzado.' });
    return false;
  }

  const contactType = String(
    (readOnly
      ? new URLSearchParams(req.originalUrl.split('?')[1] || '').get('tipo')
      : (req as Request & { body?: { tipo?: unknown } }).body?.tipo) || '',
  ).toLowerCase();

  let roleAllowed = isRoleAllowed(role, { method, route, readOnly, contactType });
  if (role === 'collector') {
    const p = collectorPermissions || DEFAULT_COLLECTOR_PERMISSIONS;
    if (/^\/shelf-visits(?:\/|$)/.test(route)) roleAllowed = Boolean(p?.visitExecute && p?.shelfReview);
    if (route === '/collections/tasks') roleAllowed = Boolean(p?.collectionsPayments);
    if (route === '/collections/assignments') roleAllowed = Boolean(p?.collectionsPayments || p?.visitSchedule || p?.visitExecute || p?.shelfReview || p?.shelfPhotos || p?.shelfArrange);
    if (route === '/collections/visits') roleAllowed = Boolean(p?.visitSchedule || p?.visitExecute || p?.shelfReview || p?.shelfPhotos || p?.shelfArrange);
    if (route.startsWith('/collections/payments/')) roleAllowed = Boolean(p?.collectionsPayments);
    if (route.startsWith('/collections/visits/')) roleAllowed = Boolean(p?.visitExecute);
  }
  const allowed = !(OWNER_ONLY_ROUTES.test(route) && role !== 'owner' && role !== 'admin') && roleAllowed;
  if (!allowed) {
    res.status(403).json({ error: 'Tu rol no permite esta operación.' });
    return false;
  }
  return true;
}

/** Treats X-Company-Id only as a selector; membership, company and subscription come from server storage. */
export function createCompanyAccessMiddleware(store: LocalPlatformStore): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const identity = (req as FirebaseAuthenticatedRequest).firebaseIdentity;
    const companyId = req.get('x-company-id')?.trim();
    if (!identity?.uid) return res.status(401).json({ error: 'Se requiere una identidad verificada.' });
    if (!companyId) return res.status(400).json({ error: 'Selecciona una empresa autorizada.' });
    try {
      const state = store.readState();
      const user = state.users.find((item) => item.subject === identity.uid);
      const membership = user && state.memberships.find((item) => item.userId === user.id && item.companyId === companyId && item.status === 'active');
      const company = state.companies.find((item) => item.id === companyId);
      if (!user || !membership || !company) return res.status(403).json({ error: 'No tienes una membresía activa para esta empresa.' });
      if (company.status !== 'active' || !hasActiveSubscription(state, company.id)) return res.status(403).json({ error: 'La empresa o su suscripción no están habilitadas para operar.' });
      const subscription = state.subscriptions.find((item) => item.companyId === companyId)!;
      const plan = state.plans.find((item) => item.id === subscription.planId)!;
      const industryTemplate = resolveIndustryTemplate(company.workspace?.industryTemplate, company.activity || '');
      const paymentProcesses = resolveCompanyPaymentProcesses(company.workspace?.paymentProcesses);
      const bdvVerificationAvailable = companyBdvVerificationAvailable(company.id, company.workspace?.paymentProcesses);
      if (!checkTenantPermissions(req, res, membership.role, plan.modules, industryTemplate, membership.collectorPermissions, paymentProcesses, bdvVerificationAvailable)) return;
      const tenant = {
        platformUserId: user.id, companyId, uid: identity.uid, role: membership.role, ...(membership.collectorPermissions ? { collectorPermissions: membership.collectorPermissions } : {}),
        industryTemplate: resolveIndustryTemplate(company.workspace?.industryTemplate, company.activity || ''),
        ...(company.workspace?.healthSpecialty === 'dentistry' ? { healthSpecialty: 'dentistry' as const } : {}),
        paymentProcesses, bdvVerificationAvailable,
        maxProducts: plan.limits.products,
      } satisfies TenantStorageContext;
      (req as TenantAuthenticatedRequest).tenant = tenant;
      tenantStorageContext.run(tenant, next);
    } catch {
      return res.status(503).json({ error: 'El control de empresas no está disponible.' });
    }
  };
}

export function createPostgresCompanyAccessMiddleware(
  repository: TenantRepository,
  secrets: TenantSecretProvider,
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const identity = (req as FirebaseAuthenticatedRequest).firebaseIdentity;
    try {
      const tenant = await resolveAuthorizedTenant({
        identity: identity?.uid ? {
          provider: 'firebase',
          subject: identity.uid,
          ...(identity.email ? { email: identity.email } : {}),
        } : null,
        requestedCompanyId: req.get('x-company-id'),
        repository,
        secrets,
      });
      if (!checkTenantPermissions(req, res, tenant.role, tenant.modules, tenant.industryTemplate, tenant.collectorPermissions, tenant.paymentProcesses, tenant.bdvVerificationAvailable)) return;
      const context: TenantStorageContext = {
        platformUserId: tenant.platformUserId,
        companyId: tenant.companyId,
        companySlug: tenant.companySlug,
        uid: identity!.uid,
        role: tenant.role,
        collectorPermissions: tenant.collectorPermissions,
        industryTemplate: tenant.industryTemplate,
        ...(tenant.healthSpecialty === 'dentistry' ? { healthSpecialty: 'dentistry' } : {}),
        paymentProcesses: resolveCompanyPaymentProcesses(tenant.paymentProcesses),
        bdvVerificationAvailable: tenant.bdvVerificationAvailable,
        connectionString: tenant.connectionString,
        maxProducts: tenant.maxProducts,
      };
      (req as TenantAuthenticatedRequest).tenant = context;
      tenantStorageContext.run(context, next);
    } catch (error) {
      if (error instanceof TenantResolutionError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      return res.status(503).json({ error: 'No se pudo validar la empresa y su conexión.' });
    }
  };
}

export function requireTenantRole(...allowed: MembershipRole[]): RequestHandler {
  return (req, res, next) => {
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    if (!tenant) return res.status(403).json({ error: 'No hay una empresa autorizada en esta sesión.' });
    if (!allowed.includes(tenant.role)) return res.status(403).json({ error: 'Tu rol no permite esta operación.' });
    next();
  };
}

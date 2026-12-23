import type { Express } from 'express';
import { companyBdvVerificationAvailable, parseCompanyPaymentProcesses, resolveCompanyPaymentProcesses, type CompanyPaymentProcesses } from '../../src/domain/companyPaymentProcesses.ts';
import type { TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { requireTenantRole } from '../multiempresa/companyAccess.ts';

export function registerCompanyPaymentProcessRoutes(app: Express, save: (companyId: string, actorUid: string, processes: CompanyPaymentProcesses) => Promise<boolean> | boolean) {
  // Membership/plan middleware resolves the company before this route. No selector
  // from the request body can choose an account, credential, or different tenant.
  app.get('/api/company/payment-processes', (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    if (!tenant) return res.status(403).json({ error: 'No hay una empresa autorizada en esta sesión.' });
    return res.json({ companyId: tenant.companyId, processes: resolveCompanyPaymentProcesses(tenant.paymentProcesses),
      canEdit: tenant.role === 'owner', binancePayAvailable: false,
      bdvVerificationAvailable: tenant.bdvVerificationAvailable !== false && resolveCompanyPaymentProcesses(tenant.paymentProcesses).bdvVerification });
  });
  app.put('/api/company/payment-processes', requireTenantRole('owner'), async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const tenant = (req as TenantAuthenticatedRequest).tenant!;
    // Only three booleans accepted. Secret keys, connection state and companyId cannot be set.
    const processes = parseCompanyPaymentProcesses(req.body);
    if (!processes) return res.status(400).json({ error: 'Selecciona valores válidos para los tres procesos de cobro.' });
    try {
      const saved = await save(tenant.companyId, tenant.uid, processes);
      return saved ? res.json({ companyId: tenant.companyId, processes, canEdit: true, binancePayAvailable: false, bdvVerificationAvailable: companyBdvVerificationAvailable(tenant.companyId, processes) })
        : res.status(403).json({ error: 'No tienes permiso para cambiar los procesos de esta empresa.' });
    } catch {
      return res.status(503).json({ error: 'No se pudieron guardar los procesos de esta empresa.' });
    }
  });
}

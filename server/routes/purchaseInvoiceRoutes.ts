import type { Express, Request, Response, RequestHandler } from 'express';
import { analyzePurchaseInvoice } from '../purchaseInvoiceAi.ts';
import { commitPurchaseInvoice } from '../purchases/commitPurchaseInvoice.ts';
import { commitPurchaseInvoice as commitLegacyPurchaseInvoice } from '../purchases/commitPurchaseInvoiceLegacy.ts';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';
import { purchasePaymentsEnabledForCompany } from '../purchases/purchasePaymentPolicy.ts';
import { normalizeLandedFreight } from '../../src/domain/purchaseLandedCost.ts';
import { logger } from '../logger.ts';
import { compressFiscalPdfDataUrl } from '../fiscalPdfCompression.ts';

// Scope the corrected confirmation to the authorized Fitgurt tenant.
const FITGURT_COMPANY_ID = 'd20b38eb-6cea-4b5f-85f1-b89b084e3a44';
export function purchaseConfirmationForCompany(companyId: string) {
  return companyId === FITGURT_COMPANY_ID ? commitPurchaseInvoice : commitLegacyPurchaseInvoice;
}

export function registerPurchaseInvoiceRoutes(
  app: Express, adminOnly: RequestHandler, confirm?: typeof commitPurchaseInvoice,
  freightEnabled: () => boolean = () => purchasePaymentsEnabledForCompany(tenantStorageContext.getStore()?.companyId),
): void {
  app.post('/api/purchases/scan-invoice', adminOnly, async (req: Request, res: Response) => {
    try {
      const { documentBase64 } = req.body || {};
      if (typeof documentBase64 !== 'string' || documentBase64.length < 50) {
        return res.status(400).json({ success: false, error: 'Adjunta una fotografía o PDF de la factura.' });
      }
      const tenant = tenantStorageContext.getStore();
      if (!tenant?.companyId) {
        return res.status(403).json({ success: false, error: 'No hay una empresa activa autorizada para esta operación.' });
      }
      // Reducir el peso del PDF antes de enviarlo a Gemini, sin alterar
      // documentos firmados ni reemplazar el original si no queda más pequeño.
      const pdfOptimization = await compressFiscalPdfDataUrl(documentBase64);
      const documentForAi = pdfOptimization?.dataUrl || documentBase64;
      if (pdfOptimization?.compressed) {
        logger.info('[PDF] Factura de compra optimizada antes de Gemini:', {
          originalBytes: pdfOptimization.originalBytes,
          optimizedBytes: pdfOptimization.storedBytes,
        });
      }
      const draft = await analyzePurchaseInvoice(documentForAi, tenant.industryTemplate || 'comercio general');
      return res.json({ success: true, draft, persisted: false, requiresReview: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('[Purchase invoice scan] No se pudo analizar el documento:', message);
      const retryable = /503|high demand|UNAVAILABLE|429|RESOURCE_EXHAUSTED|fetch failed|ECONNRESET|ETIMEDOUT|timeout|aborted|aborterror|socket|network/i.test(message);
      if (retryable) res.setHeader('Retry-After', '3');
      return res.status(retryable ? 503 : 400).json({
        success: false,
        error: retryable ? 'El servicio de IA está temporalmente ocupado. Conserva el documento y vuelve a intentarlo.' : message,
        retryable,
      });
    }
  });

  app.post('/api/purchases/confirm', adminOnly, async (req: Request, res: Response) => {
    try {
      const tenant = tenantStorageContext.getStore();
      if (!tenant?.companyId || !tenant.uid) {
        return res.status(403).json({ success: false, error: 'No hay una empresa activa autorizada para esta operación.' });
      }
      const { draft, mappings, exchangeRate, landedFreight: rawFreight } = req.body || {};
      const landedFreight = normalizeLandedFreight(rawFreight);
      if (landedFreight && (!freightEnabled() || tenant.industryTemplate !== 'footwear')) {
        return res.status(403).json({ success: false, error: 'El flete capitalizado aún no está habilitado para esta empresa.' });
      }
      if (tenant.industryTemplate === 'footwear' && draft && Array.isArray(draft.lines)) {
        draft.lines = draft.lines.map((line: any) => ({ ...line, inventoryClassification: 'Mercancía' }));
      }
      if (!draft || !Array.isArray(mappings)) {
        return res.status(400).json({ success: false, error: 'Faltan la factura revisada y sus relaciones con el inventario.' });
      }
      const result = await (confirm ?? (landedFreight ? commitPurchaseInvoice : purchaseConfirmationForCompany(tenant.companyId)))({
        draft,
        mappings,
        exchangeRate: Number(exchangeRate),
        userId: tenant.uid,
        ...(landedFreight ? { landedFreight } : {}),
      });
      return res.status(201).json({ success: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('[Purchase invoice confirm] No se pudo confirmar la compra:', message);
      const duplicate = /ya fue registrad[ao]/.test(message);
      const conflict = /inventario cambió durante/.test(message);
      return res.status(duplicate ? 409 : conflict ? 409 : 400).json({
        success: false,
        error: message || 'No se pudo confirmar la factura de compra.',
        duplicate,
      });
    }
  });
}

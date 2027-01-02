import type { Express } from 'express';
import { getNeonSql as defaultGetNeonSql } from '../db.ts';
import { requireTenantRole, type TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { logger } from '../logger.ts';
import { activeCurrencyPurchases, applyCurrencyConversion, CurrencyConversionError, mutateCurrencyConversion, readCurrencyConversionSnapshot, reverseCurrencyConversion } from '../expenses/currencyConversions.ts';

export function registerCurrencyConversionRoutes(app: Express, getNeonSql = defaultGetNeonSql) {
  // Registro financiero de conversiones ya realizadas; nunca envía transferencias bancarias.
  app.get('/api/expenses/currency-conversions', requireTenantRole('owner','admin','accountant','auditor','supervisor'), async (req, res) => {
    const sql = getNeonSql();
    if (!sql || !(req as TenantAuthenticatedRequest).tenant) return res.status(503).json({ success: false, error: 'No existe conexión financiera autorizada.' });
    try {
      const { snapshot } = await readCurrencyConversionSnapshot(sql);
      return res.json({ success: true, accounts: snapshot.accounts, currencyPurchases: activeCurrencyPurchases(snapshot.currencyPurchases), currencyRevision: snapshot.revision });
    } catch (err) {
      return res.status(503).json({ success: false, error: 'No se pudo consultar la conversión de divisas.' });
    }
  });
  app.post('/api/expenses/currency-conversions', requireTenantRole('owner','admin'), async (req, res) => {
    const sql = getNeonSql(), tenant = (req as TenantAuthenticatedRequest).tenant;
    if (!sql || !tenant) return res.status(503).json({ success: false, error: 'La empresa no tiene conexión financiera autorizada.' });
    try {
      const result = await mutateCurrencyConversion(sql, snapshot => applyCurrencyConversion(snapshot, req.body, tenant.uid));
      return res.status(result.duplicate ? 200 : 201).json({ success: true, data: result.record,
        accounts: result.snapshot.accounts, currencyPurchases: activeCurrencyPurchases(result.snapshot.currencyPurchases),
        currencyRevision: result.snapshot.revision, duplicate: result.duplicate });
    } catch (err) {
      if (err instanceof CurrencyConversionError) return res.status(err.status).json({ success: false, error: err.message });
      logger.error('No se pudo confirmar conversión de divisas:', err);
      return res.status(503).json({ success: false, error: 'No se confirmó el registro. Conserva el comprobante y reintenta con la misma referencia.' });
    }
  });
  app.post('/api/expenses/currency-conversions/:id/reverse', requireTenantRole('owner','admin'), async (req, res) => {
    const sql = getNeonSql(), tenant = (req as TenantAuthenticatedRequest).tenant;
    if (!sql || !tenant) return res.status(503).json({ success: false, error: 'La empresa no tiene conexión financiera autorizada.' });
    try {
      const result = await mutateCurrencyConversion(sql, snapshot => reverseCurrencyConversion(snapshot, req.params.id, tenant.uid));
      return res.json({ success: true, data: result.record, accounts: result.snapshot.accounts,
        currencyPurchases: activeCurrencyPurchases(result.snapshot.currencyPurchases), currencyRevision: result.snapshot.revision });
    } catch (err) {
      if (err instanceof CurrencyConversionError) return res.status(err.status).json({ success: false, error: err.message });
      logger.error('No se pudo confirmar anulación de conversión:', err);
      return res.status(503).json({ success: false, error: 'No se confirmó la anulación.' });
    }
  });

}

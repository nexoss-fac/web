import type { Express, RequestHandler } from 'express';
import pg from 'pg';
import { previewTemporaryCasheaOrder, readTemporaryPreviewConfig } from '../banking/casheaTemporaryPreview.ts';
import { tenantStorageContext, type TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { hasMakdCreditWorkspace } from '../../src/domain/makdCreditCompany.ts';
import { cents } from '../../src/domain/casheaExistingMovement.ts';
import { CasheaReviewRequired, linkExistingCasheaQuota, parseQuotaEvidence, type CasheaQuery } from '../banking/casheaQuotaLink.ts';

type Transaction = <T>(connectionString: string, write: boolean, run: (query: CasheaQuery) => Promise<T>) => Promise<T>;
const transaction: Transaction = async (connectionString, write, run) => {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 4000 });
  await client.connect();
  try {
    await client.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '2s'; SET LOCAL idle_in_transaction_session_timeout = '8s'");
    const result = await run((statement, params) => client.query(statement, params));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
};

export function registerCasheaQuotaRoutes(app: Express, adminOnly: RequestHandler, runTransaction = transaction) {
  app.post('/api/bank-reconciliations/:id/cashea-quota', adminOnly, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    const context = tenantStorageContext.getStore();
    if (!tenant?.uid || !context?.connectionString || context.companyId !== tenant.companyId || req.body?.companyId !== tenant.companyId || !hasMakdCreditWorkspace(tenant.companyId, tenant.industryTemplate))
      return res.status(403).json({ error: 'No se pudo confirmar el acceso bancario de la empresa seleccionada.' });
    const evidence = parseQuotaEvidence(req.body);
    const preview = req.body?.mode === 'preview';
    const confirmed = req.body?.mode === 'apply' && req.body?.confirmedOrder === true;
    const expected = preview ? null : cents(req.body?.expectedRemaining);
    if (!evidence || (!preview && (!confirmed || expected === null)) || !req.params.id || req.params.id.length > 64)
      return res.status(400).json({ error: 'Verifica la orden, la referencia, la fecha y el importe en Bs antes de vincular la cuota.' });
    try {
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Caracas', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const result = await runTransaction(context.connectionString, !preview, query =>
        linkExistingCasheaQuota(query, req.params.id, evidence, tenant.uid, expected, today));
      return res.json({ success: true, preview, ...result });
    } catch (error) {
      if (error instanceof CasheaReviewRequired) return res.status(409).json({ error: error.message });
      return res.status(503).json({ error: 'No se pudo confirmar la conciliación. Vuelve a consultar el movimiento antes de reintentar.' });
    }
  });
  app.post('/api/bank-reconciliations/:id/cashea-temporary-preview', adminOnly, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    const context = tenantStorageContext.getStore();
    const config = readTemporaryPreviewConfig(process.env.NEXOSS_CASHEA_TEMPORARY_PREVIEW);
    if (!config || !tenant?.uid || !context?.connectionString || context.companyId !== tenant.companyId
      || req.body?.companyId !== tenant.companyId || !hasMakdCreditWorkspace(tenant.companyId,tenant.industryTemplate)
      || typeof req.params.id !== 'string' || req.params.id.length > 64) return res.sendStatus(404);
    if (!['available','preview'].includes(req.body?.mode)) return res.sendStatus(405);
    try {
      const today = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      const result = await runTransaction(context.connectionString,false,query =>
        previewTemporaryCasheaOrder(query,req.params.id,config,tenant.uid,today,req.body.mode === 'available'));
      return result ? res.json(result) : res.sendStatus(404);
    } catch (error) {
      return res.status(409).json({error:error instanceof CasheaReviewRequired ? error.message : 'No se pudo verificar el saldo en modo de solo lectura.'});
    }
  });

}

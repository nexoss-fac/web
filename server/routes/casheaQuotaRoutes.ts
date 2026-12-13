import type { Express, RequestHandler } from 'express';
import pg from 'pg';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { applyTemporaryCasheaOrder, previewTemporaryCasheaOrder, readTemporaryBatchConfig, readTemporaryPreviewConfig } from '../banking/casheaTemporaryPreview.ts';
import { tenantStorageContext, type TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { hasMakdCreditWorkspace } from '../../src/domain/makdCreditCompany.ts';
import { cents } from '../../src/domain/casheaExistingMovement.ts';
import { CasheaReviewRequired, linkExistingCasheaQuota, parseQuotaEvidence, type CasheaQuery } from '../banking/casheaQuotaLink.ts';

const temporaryKey = randomBytes(32);
const signTemporary = (actor:string,id:string,config:unknown,expires:number) =>
  createHmac('sha256',temporaryKey).update(JSON.stringify([actor,id,config,expires])).digest();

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
    const legacy = readTemporaryPreviewConfig(process.env.NEXOSS_CASHEA_TEMPORARY_PREVIEW);
    const batch = readTemporaryBatchConfig(process.env.NEXOSS_CASHEA_PUNCTUAL_BATCH).filter(c=>c.companyId===tenant?.companyId);
    if ((!legacy && !batch.length) || !tenant?.uid || !context?.connectionString || context.companyId !== tenant.companyId
      || req.body?.companyId !== tenant.companyId || !hasMakdCreditWorkspace(tenant.companyId,tenant.industryTemplate)
      || typeof req.params.id !== 'string' || req.params.id.length > 64) return res.sendStatus(404);
    const mode = req.body?.mode;
    if (!['available','preview','apply'].includes(mode)) return res.sendStatus(405);
    const today = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    try {
      const id = req.params.id;
      const configs = batch.length ? batch : legacy ? [legacy] : [];
      const config = await runTransaction(context.connectionString,false,async query=>{
        for (const candidate of configs) {
          if (await previewTemporaryCasheaOrder(query,id,candidate,tenant.uid,today,true)) return candidate;
        }
        return null;
      });
      if (!config) return res.sendStatus(404);
      if (mode==='available') return res.json({available:true});
      // The one-time batch release is read-only, independently of environment configuration.
      const mayApply = config.companyId
    ? process.env.NEXOSS_CASHEA_PUNCTUAL_APPLY === batch.map(c => c.order).sort().join(',')
    : process.env.NEXOSS_CASHEA_TEMPORARY_APPLY === config.order;
      if (mode === 'apply' && !mayApply) return res.sendStatus(405);
      if (mode === 'apply') {
        const { token, expires } = req.body;
        if (!Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now()+300000
          || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)
          || !timingSafeEqual(Buffer.from(token,'hex'),signTemporary(tenant.uid,id,config,expires)))
          return res.status(409).json({error:'Verifica de nuevo el saldo antes de confirmar.'});
      }
      if (mode === 'apply') {
        const applied = await runTransaction(context.connectionString,true,query => applyTemporaryCasheaOrder(query,id,config,tenant.uid,today));
        return res.json(applied);
      }
      const result = await runTransaction(context.connectionString,false,query =>
        previewTemporaryCasheaOrder(query,id,config,tenant.uid,today,false));
      if (!result) return res.sendStatus(404);
      if (mode === 'preview' && mayApply) {
        const expires = Date.now()+300000;
        return res.json({...result, expires, token:signTemporary(tenant.uid,id,config,expires).toString('hex')});
      }
      return res.json(result);
    } catch (error) {
      return res.status(409).json({error:error instanceof CasheaReviewRequired ? error.message : 'No se pudo verificar el saldo en modo de solo lectura.'});
    }
  });

}

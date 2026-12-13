import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { RequestHandler } from 'express';
import { previewMakdCashClose, dueCashCloseDay } from './makdDailyClose.ts';
import { parseNoticeSchedule } from '../../src/domain/companyNoticeSchedules.ts';
import { readMailConfig, sendMail } from '../mail/mailer.ts';
import { MAKD_CREDIT_COMPANY_ID as companyId } from '../../src/domain/makdCreditCompany.ts';

const issuer = 'https://token.actions.githubusercontent.com';
export const closeAudience = 'https://nexoss.site/jobs/makd-cierre';
const jwks = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'), { timeoutDuration: 5000 });
export function approvedCloseEvent(c: JWTPayload) {
  if (c.repository_id !== '1423753757' || c.repository !== 'nexoss-fac/web'
    || c.ref !== 'refs/heads/main'
    || c.workflow_ref !== 'nexoss-fac/web/.github/workflows/makd-cierre-20-caracas.yml@refs/heads/main'
    || c.sub !== 'repo:nexoss-fac/web:ref:refs/heads/main') return null;
  return c.event_name === 'schedule' || c.event_name === 'workflow_dispatch' ? c.event_name : null;
}

type Query = (statement: string, params: unknown[]) => Promise<Record<string, unknown>[]>;
export async function makdClosePaused(query:Query) {
  const [t]=await query("SELECT to_regclass('public.nexoss_internal_notice_preferences') AS present",[]);
  if(!t?.present) return false;
  const [row]=await query('SELECT settings FROM nexoss_internal_notice_preferences WHERE company_id=$1 AND notice_kind=$2',[companyId,'cash_close']);
  if(!row) return false;
  const prefs=parseNoticeSchedule(row.settings);
  if(!prefs || prefs.kind!=='cash_close' || prefs.audience!=='owner' || prefs.time!=='20:00') throw Error('Invalid cash close preferences');
  return !prefs.enabled;
}
type Dependencies = {
  loadAuthorizedReader: () => Promise<Query | null>;
  verify?: (token: string) => Promise<JWTPayload>;
  now?: () => Date;
  env?: Record<string,string|undefined>;
};
const verifyGithub = async (token: string) => (await jwtVerify(token, jwks, {
  issuer, audience: closeAudience, algorithms: ['RS256'], maxTokenAge: '6 minutes', clockTolerance: 10,
  requiredClaims: ['exp','iat','sub'],
})).payload;

// One immutable destination configured outside source; no caller-supplied dates, company, or email.
export function createMakdCloseJob(deps: Dependencies): RequestHandler {
  return async (req, res) => {
    const env = deps.env ?? process.env;
    res.set('Cache-Control','no-store');
    if (env.MAKD_CLOSE_JOB_ENABLED !== '1') {res.sendStatus(404);return;}
    const m = /^Bearer ([\w.-]{1,12000})$/.exec(req.get('authorization') ?? '');
    if (!m) {res.sendStatus(401);return;}
    let event: ReturnType<typeof approvedCloseEvent>;
    try {event=approvedCloseEvent(await (deps.verify ?? verifyGithub)(m[1]));}
    catch {res.sendStatus(401);return;}
    if (!event) {res.sendStatus(403);return;}
    const email = env.MAKD_CLOSE_OWNER_EMAIL?.trim();
    if (!email || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {res.sendStatus(503);return;}
    const now = deps.now?.() ?? new Date();
    const day = dueCashCloseDay(now);
    if (!day && event==='schedule') {res.status(200).json({result:'outside-window'});return;}
    try {
      const query = await deps.loadAuthorizedReader();
      if (!query) {res.sendStatus(503);return;}
      // Manual GitHub runs only verify the scoped datastore access, never send.
      if (event==='workflow_dispatch') {
        await query('SELECT 1 FROM cash_closures LIMIT 1', []);
        res.status(200).json({result:'preview-ok'}); return;
      }
      const [notice] = await previewMakdCashClose({companyId,query}, [{tenantId:companyId,
        status:'active',role:'owner',email,emailVerified:true,cashCloseNotices:true}], now);
      if (!notice || env.MAKD_CLOSE_JOB_SEND !== '1') {
        res.status(200).json({result:'preview-ok'});return;
      }
      if(await makdClosePaused(query)) {res.status(200).json({result:'paused'}); return;}
      const config = readMailConfig(env,'notices');
      if (config.provider !== 'resend' || !config.resendApiKey || !config.from) {res.sendStatus(503);return;}
      await query(`CREATE TABLE IF NOT EXISTS nexoss_makd_close_delivery (
        delivery_key text PRIMARY KEY, report_day date NOT NULL UNIQUE, processed_at timestamptz NOT NULL DEFAULT now()
      )`,[]);
      const prior = await query('SELECT 1 FROM nexoss_makd_close_delivery WHERE report_day=$1::date LIMIT 1',[day]);
      if (prior.length) {res.status(200).json({result:'already-sent'});return;}
      const result = await sendMail(notice.message,config,{fetch:async(url,options) => {
        const headers=new Headers(options?.headers);
        headers.set('Idempotency-Key',`makd-close/${companyId}/${day}`);
        return fetch(url,{...options,headers});
      }});
      if (!result.sent) {res.sendStatus(503);return;}
      await query('INSERT INTO nexoss_makd_close_delivery(delivery_key,report_day) VALUES ($1,$2::date) ON CONFLICT DO NOTHING',
        [notice.stableKey,day]);
      res.status(200).json({result:'sent'});
    } catch {res.sendStatus(503);}
  };
}

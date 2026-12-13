import type { Express, Request, RequestHandler } from 'express';
import { noticeDefaults, parseNoticeSchedule } from '../../src/domain/companyNoticeSchedules.ts';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import type { getNeonSql } from '../db.ts';

type Sql = NonNullable<ReturnType<typeof getNeonSql>>;
const path='/api/company/notice-schedules';
function liveCashControl(companyId:string) {
  if(companyId!==MAKD_CREDIT_COMPANY_ID || process.env.MAKD_CLOSE_JOB_ENABLED!=='1') return null;
  return process.env.MAKD_CLOSE_JOB_SEND==='1' ? 'live' : 'preview';
}
const create = (sql:Sql) => sql`
  CREATE TABLE IF NOT EXISTS nexoss_internal_notice_preferences (
    company_id text NOT NULL,
    notice_kind text NOT NULL,
    settings jsonb NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(company_id, notice_kind)
  )`;
export function registerCompanyNoticeSchedules(app:Express, adminOnly:RequestHandler, getSql:typeof getNeonSql) {
  app.get(path,adminOnly,async (_req,res)=>{
    const scope=tenantStorageContext.getStore(),sql=getSql();
    if(!scope?.companyId || !sql) return res.status(503).json({error:'No se pudo validar la empresa.'});
    try {
      const [table]=await sql`SELECT to_regclass('public.nexoss_internal_notice_preferences') AS present`;
      const rows=table?.present ? await sql`SELECT settings FROM nexoss_internal_notice_preferences WHERE company_id=${scope.companyId}` : [];
      const existing=rows.map(r=>parseNoticeSchedule(r.settings)).filter(Boolean);
      const cashControl=liveCashControl(scope.companyId);
      const schedules=noticeDefaults.map(item=>{
        const saved=existing.find(x=>x?.kind===item.kind);
        // Do not require a new preference for the existing approved 20:00 schedule.
        return item.kind==='cash_close' && cashControl
          ? {...item,time:'20:00',audience:'owner',enabled:saved?.enabled??true}
          : saved??item;
      });
      res.set('Cache-Control','no-store').json({schedules,cashControl});
    } catch {res.status(503).json({error:'No se pudo cargar la programación.'});}
  });
  app.put(path,adminOnly,async (req:Request,res)=>{
    const scope=tenantStorageContext.getStore(),sql=getSql();
    if(!scope?.companyId || !scope.uid || !sql) return res.status(503).json({error:'No se pudo validar la empresa.'});
    const value=parseNoticeSchedule(req.body);
    if(!value) return res.status(400).json({error:'El horario o los destinatarios no son válidos.'});
    const cashControl=liveCashControl(scope.companyId);
    if(value.kind==='cash_close' && cashControl && (value.time!=='20:00' || value.audience!=='owner'))
      return res.status(409).json({error:'El cierre conectado usa las 8:00 p. m. y el correo del propietario.'});
    try{
      await create(sql);
      await sql`INSERT INTO nexoss_internal_notice_preferences (company_id,notice_kind,settings,updated_by)
       VALUES (${scope.companyId},${value.kind},${JSON.stringify(value)}::jsonb,${scope.uid})
       ON CONFLICT(company_id,notice_kind) DO UPDATE SET settings=excluded.settings,updated_by=excluded.updated_by,updated_at=now()`;
      res.json({schedule:value,cashControl});
    }catch {res.status(503).json({error:'No se pudo guardar la programación.'});}
  });
}

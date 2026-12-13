export const NOTICE_KINDS = ['cash_close','collections_overdue','payment_confirmed','birthdays','sales_summary'] as const;
export type NoticeKind = typeof NOTICE_KINDS[number];
export type Cadence = 'event' | 'daily' | 'weekly' | 'monthly';
export type NoticeSchedule = { kind: NoticeKind; enabled: boolean; cadence: Cadence; time: string | null; audience: 'owner' | 'admin' | 'admin_and_cash' };
export const noticeDefaults: readonly NoticeSchedule[] = [
  {kind:'cash_close',enabled:false,cadence:'daily',time:'20:00',audience:'admin'},
  {kind:'collections_overdue',enabled:false,cadence:'daily',time:'08:00',audience:'admin'},
  {kind:'payment_confirmed',enabled:false,cadence:'event',time:null,audience:'admin'},
  {kind:'birthdays',enabled:false,cadence:'daily',time:'08:00',audience:'admin'},
  {kind:'sales_summary',enabled:false,cadence:'weekly',time:'08:00',audience:'admin'},
];
export function scheduleOptions(kind: NoticeKind): readonly Cadence[] {
  return kind === 'payment_confirmed' ? ['event'] : kind === 'sales_summary' ? ['daily','weekly','monthly'] : ['daily'];
}
export function parseNoticeSchedule(input: unknown): NoticeSchedule | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const r=input as Record<string, unknown>;
  if (Object.keys(r).some(k=>!['kind','enabled','cadence','time','audience'].includes(k))) return null;
  if (!(NOTICE_KINDS as readonly unknown[]).includes(r.kind) || typeof r.enabled!=='boolean') return null;
  const kind=r.kind as NoticeKind;
  if (!(scheduleOptions(kind) as readonly unknown[]).includes(r.cadence)) return null;
  if (r.cadence === 'event' ? r.time !== null : typeof r.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(r.time)) return null;
  if (r.audience !== 'owner' && r.audience !== 'admin' && r.audience !== 'admin_and_cash') return null;
  return {kind,enabled:r.enabled,cadence:r.cadence as Cadence,time:r.time as string|null,audience:r.audience};
}

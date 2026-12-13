/** Unwired internal scheduler adapter. Loading this module does not send mail. */
import { mailConfigProblem, sendMail, type MailDeps } from '../mail/mailer.ts';
import {
  claimFitgurtNotice, configuredFitgurtNoticePlanner, finishFitgurtNotice, fitgurtNoticeMailConfig,
  type FitgurtNoticeReader, type FitgurtNoticeScope, type NoticePreview,
} from './fitgurtNotices.ts';

type Env = Record<string, string | undefined>;

export interface FitgurtDeliveryResult {
  status: 'disabled' | 'processed';
  planned: number;
  accepted: number;
  skipped: number;
  review: number;
}

const empty = (status: FitgurtDeliveryResult['status']): FitgurtDeliveryResult =>
  ({ status, planned: 0, accepted: 0, skipped: 0, review: 0 });

/**
 * Construct from process configuration, a trusted independently resolved Fitgurt
 * connection and the system clock. No ambient web request / active company.
 * The returned functions do not accept untrusted routes, recipient lists, scope
 * or timestamps. Payment accepts only the persisted outbox event's primary key.
 */
export function createFitgurtNoticeDelivery(
  boot: {
    env: Env;
    scope: FitgurtNoticeScope;
    db: FitgurtNoticeReader;
    clock?: () => Date;
    mailDeps?: MailDeps;
  },
) {
  const { env } = boot;
  if (env.NEXOSS_FITGURT_NOTICE_DELIVERY !== 'true') return {
    runDaily: async (): Promise<FitgurtDeliveryResult> => empty('disabled'),
    runCommittedPayment: async (_paymentId: string): Promise<FitgurtDeliveryResult> => empty('disabled'),
  };

  // Snapshot at boot: a change takes effect with the controlled scheduler reload,
  // not with a payload supplied to a job or a mutation of boot options later.
  const scope = { ...boot.scope };
  const db = { companyId: boot.db.companyId, query: boot.db.query.bind(boot.db) };
  const planner = configuredFitgurtNoticePlanner(scope, db, {
    administration: env.NEXOSS_FITGURT_NOTICE_ADMIN_TO ?? '',
    salesperson: env.NEXOSS_FITGURT_NOTICE_SELLER_TO ?? '',
  });
  const includeUpcoming = env.NEXOSS_FITGURT_NOTICE_UPCOMING === 'true';
  const provider = fitgurtNoticeMailConfig(env);
  if (provider.provider !== 'resend' || mailConfigProblem(provider)) {
    throw new Error('Revisa el remitente de avisos y el proveedor Resend antes de activar Fitgurt.');
  }
  const now = boot.clock ?? (() => new Date());
  const deps = { ...boot.mailDeps };

  async function deliver(previews: NoticePreview[]): Promise<FitgurtDeliveryResult> {
    const result = { ...empty('processed'), planned: previews.length };
    for (const preview of previews) {
      if (!await claimFitgurtNotice(scope, db, preview.stableKey)) { result.skipped += 1; continue; }
      // The claim is durable and already committed. Do not silently retry
      // a timeout, provider uncertainty, crash or finalization failure.
      const attempt = await sendMail(preview.message, provider, deps);
      const finalized = await finishFitgurtNotice(scope, db, preview.stableKey, attempt.sent ? 'sent' : 'needs_review');
      if (attempt.sent && finalized) result.accepted += 1;
      else result.review += 1;
    }
    return result;
  }

  return {
    runDaily: async () => deliver(await planner.daily(now(), includeUpcoming)),
    runCommittedPayment: async (paymentId: string) => deliver(await planner.payment(paymentId)),
  };
}

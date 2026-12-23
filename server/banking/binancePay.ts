/**
 * Isolated Binance Pay receipt verifier. Not registered with Express/POS.
 * No production configuration, transfer or trading endpoint is exposed.
 * Contract: https://developers.binance.com/docs/pay/rest-api/Get-Pay-Trade-History
 */
import { createHash, createHmac } from 'node:crypto';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import type { TenantStorageContext } from '../multiempresa/companyAccess.ts';

const HISTORY_ENDPOINT = 'https://api.binance.com/sapi/v1/pay/transactions';
const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;
const HISTORY_LIMIT = 100;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const BINANCE_UID = /^\d{1,32}$/;
const ALLOWED_ROLES = new Set(['owner', 'admin', 'cashier', 'supervisor']);
type Environment = Record<string, string | undefined>;
type VerifyInput = { transactionId: unknown; amountUsdt: unknown };
type PilotScope = Pick<TenantStorageContext, 'uid' | 'companyId' | 'role' | 'industryTemplate'>;
type ResultCode = 'DISABLED' | 'FORBIDDEN' | 'CONFIGURATION_REQUIRED' | 'INVALID_INPUT' | 'PROVIDER_UNAVAILABLE' |
  'HISTORY_INCOMPLETE' | 'NOT_FOUND' | 'AMBIGUOUS' | 'NOT_ELIGIBLE' | 'WRONG_RECIPIENT' | 'AMOUNT_MISMATCH' | 'INVALID_TIME';

export interface VerifiedBinancePayReceipt {
  provider: 'binance-pay';
  companyId: typeof MAKD_CREDIT_COMPANY_ID;
  transactionId: string;
  amountUsdt: string;
  amountCents: string;
  recipientHash: string;
  transactionTime: number;
}
export type BinancePayVerification = { ok: true; receipt: VerifiedBinancePayReceipt } |
  { ok: false; code: ResultCode };
const denied = (code: ResultCode): BinancePayVerification => ({ ok: false, code });

/** String arithmetic, never float or tolerance. Binance returns up to eight decimals. */
function decimalAtoms(value: unknown, places: number): bigint | null {
  if (typeof value !== 'string' || !new RegExp('^(0|[1-9][0-9]{0,9})(?:\\.[0-9]{1,' + places + '})?$').test(value)) return null;
  const [whole, fraction=''] = value.split('.');
  return BigInt(whole) * (10n ** BigInt(places)) + BigInt(fraction.padEnd(places, '0'));
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Verify without consuming a payment. The receipt is only intended for an internal
 * checkout transaction which atomically inserts a unique durable claim and the sale.
 * Never return this object as proof to be trusted from a client.
 */
export async function verifyBinancePayReceipt(
  tenant: PilotScope | null,
  input: VerifyInput,
  options: { env?: Environment; now?: () => number; fetchImpl?: typeof fetch } = {},
): Promise<BinancePayVerification> {
  const env = options.env ?? process.env;
  if (!tenant?.uid || tenant.companyId !== MAKD_CREDIT_COMPANY_ID ||
      tenant.industryTemplate !== 'footwear' || !ALLOWED_ROLES.has(tenant.role)) return denied('FORBIDDEN');
  if (env.NEXOSS_BINANCE_PAY_PILOT_ENABLED !== 'true') return denied('DISABLED');
  const apiKey = env.MAKD_BINANCE_PAY_API_KEY?.trim();
  const secret = env.MAKD_BINANCE_PAY_API_SECRET?.trim();
  const receiver = env.MAKD_BINANCE_PAY_RECEIVER_UID?.trim();
  if (!apiKey || !secret || !receiver || !BINANCE_UID.test(receiver)) return denied('CONFIGURATION_REQUIRED');

  const transactionId = input?.transactionId;
  const expectedCents = decimalAtoms(input?.amountUsdt, 2);
  if (typeof transactionId !== 'string' || !ID.test(transactionId) || expectedCents === null || expectedCents <= 0n) {
    return denied('INVALID_INPUT');
  }
  const now = (options.now ?? Date.now)();
  if (!Number.isSafeInteger(now) || now < HISTORY_WINDOW_MS) return denied('PROVIDER_UNAVAILABLE');
  const start = now-HISTORY_WINDOW_MS;
  const params = new URLSearchParams({
    timestamp: String(now), startTime: String(start), endTime: String(now),
    limit: String(HISTORY_LIMIT), recvWindow: '5000',
  });
  const signature = createHmac('sha256', secret).update(params.toString()).digest('hex');
  params.set('signature', signature);
  let payload: Record<string, unknown> | null;
  try {
    const response = await (options.fetchImpl ?? fetch)(HISTORY_ENDPOINT + '?' + params.toString(), {
      method: 'GET', headers: { 'X-MBX-APIKEY': apiKey, Accept: 'application/json' },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return denied('PROVIDER_UNAVAILABLE');
    payload = object(await response.json());
  } catch {
    // Never log provider response, signature, URL, personal data or secrets.
    return denied('PROVIDER_UNAVAILABLE');
  }
  if (!payload || payload.code !== '000000' || payload.success !== true || !Array.isArray(payload.data) ||
      payload.data.length > HISTORY_LIMIT || payload.data.some(row => !object(row))) return denied('PROVIDER_UNAVAILABLE');
  const matches = payload.data.map(object).filter(row => row?.transactionId === transactionId);
  if (matches.length === 0) return denied(payload.data.length === HISTORY_LIMIT ? 'HISTORY_INCOMPLETE' : 'NOT_FOUND');
  if (matches.length !== 1) return denied('AMBIGUOUS');
  const row = matches[0]!;
  // C2C here is Binance Pay's documented sender-to-recipient transfer,
  // not the separate Binance P2P marketplace. Refunds, boxes, payouts,
  // holdings and even unknown future order types must fail closed.
  const receivedAtoms = decimalAtoms(row.amount, 8);
  if ((row.orderType !== 'C2C' && row.orderType !== 'PAY') || row.currency !== 'USDT' ||
      receivedAtoms === null || receivedAtoms <= 0n) return denied('NOT_ELIGIBLE');
  if (object(row.receiverInfo)?.binanceId !== receiver) return denied('WRONG_RECIPIENT');
  if (typeof row.transactionTime !== 'number' || !Number.isSafeInteger(row.transactionTime) ||
      row.transactionTime < start || row.transactionTime > now) return denied('INVALID_TIME');
  if (receivedAtoms !== expectedCents * 1_000_000n) return denied('AMOUNT_MISMATCH');
  return { ok: true, receipt: {
    provider: 'binance-pay', companyId: MAKD_CREDIT_COMPANY_ID, transactionId,
    amountUsdt: (expectedCents / 100n).toString() + '.' + (expectedCents % 100n).toString().padStart(2,'0'),
    amountCents: expectedCents.toString(),
    recipientHash: createHash('sha256').update(receiver).digest('hex'),
    transactionTime: row.transactionTime,
  } };
}

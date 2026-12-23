/** Proposed schema only: not invoked by startup, route registration or migration.
 * Install in the authorized MAKD database after historical manual receipt reconciliation.
 * Inserts of server-verified receipts MUST be in the same transaction as the sale,
 * before number allocation, even when the payment is partial. An annulment must
 * retain the claim. No ON CONFLICT DO NOTHING: a duplicate aborts the whole sale.
 */
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import type { VerifiedBinancePayReceipt } from './binancePay.ts';
import { approvedUsdCents,decimalAtoms } from './binancePayPolicy.ts';
import { INVOICE_CHECKOUT_UUID } from '../sales/invoiceCheckout.ts';

export const BINANCE_PAY_CLAIMS_SCHEMA = `
CREATE TABLE IF NOT EXISTS nexoss_binance_pay_claims (
  transaction_id varchar(128) PRIMARY KEY CHECK (transaction_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  company_id uuid NOT NULL CHECK (company_id = '${MAKD_CREDIT_COMPANY_ID}'::uuid),
  sale_id varchar(64) NOT NULL REFERENCES sales_transactions(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  recipient_hash char(64) NOT NULL CHECK (recipient_hash ~ '^[0-9a-f]{64}$'),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  transaction_time timestamptz NOT NULL,
  cutoff_time timestamptz NOT NULL CHECK (transaction_time > cutoff_time),
  valuation_policy_id varchar(64) NOT NULL CHECK (valuation_policy_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  usd_per_usdt numeric(14,8) NOT NULL CHECK (usd_per_usdt > 0 AND usd_per_usdt <= 100),
  usd_equivalent_cents bigint NOT NULL CHECK (usd_equivalent_cents > 0 AND usd_equivalent_cents = round(amount_cents * usd_per_usdt)),
  created_at timestamptz NOT NULL DEFAULT NOW()
);
`;

/** Validate and bind an internal server proof to one sale, NOT a browser proof.
 * Deliberately does not execute the write (transaction ownership belongs to checkout).
 */
export function binancePayClaimParameters(receipt: VerifiedBinancePayReceipt, saleId: string, companyId: string) {
  if (!INVOICE_CHECKOUT_UUID.test(saleId) || companyId !== MAKD_CREDIT_COMPANY_ID ||
      receipt.companyId !== companyId || receipt.provider !== 'binance-pay' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(receipt.transactionId) ||
      !/^[0-9a-f]{64}$/.test(receipt.recipientHash) || !/^[1-9][0-9]{0,11}$/.test(receipt.amountCents) ||
      !Number.isSafeInteger(receipt.transactionTime)) throw new Error('Invalid internal Binance Pay claim');
  const rate=decimalAtoms(receipt.usdPerUsdt,8), cutoff=Date.parse(receipt.cutoffUtc);
  if(rate===null||rate<=0n||rate>100n*100_000_000n||!Number.isSafeInteger(cutoff)||
     new Date(cutoff).toISOString()!==receipt.cutoffUtc||receipt.transactionTime<=cutoff||
     !/^[A-Za-z0-9_-]{1,64}$/.test(receipt.valuationPolicyId)||
     approvedUsdCents(BigInt(receipt.amountCents),rate)?.toString()!==receipt.usdEquivalentCents)
    throw new Error('Invalid internal Binance Pay valuation or cutoff');
  return [
    receipt.transactionId, companyId, saleId, receipt.recipientHash, receipt.amountCents,
    new Date(receipt.transactionTime).toISOString(), receipt.cutoffUtc, receipt.valuationPolicyId, receipt.usdPerUsdt, receipt.usdEquivalentCents,
  ] as const;
}
export const BINANCE_PAY_CLAIM_INSERT =
  'INSERT INTO nexoss_binance_pay_claims(transaction_id,company_id,sale_id,recipient_hash,amount_cents,transaction_time,cutoff_time,valuation_policy_id,usd_per_usdt,usd_equivalent_cents) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)';

/** Known historical references must remain blocked independently of any sale
 * cleanup. No guessed references; owner-reviewed source must be retained.
 * Proposed DDL only; no automatic creation, population or deletion.
 */
export const BINANCE_PAY_EXCLUSIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS nexoss_binance_pay_exclusions (
  transaction_id varchar(128) PRIMARY KEY CHECK (transaction_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  company_id uuid NOT NULL CHECK (company_id = '${MAKD_CREDIT_COMPANY_ID}'::uuid),
  source_type varchar(30) NOT NULL CHECK (source_type IN ('historical_sale','historical_manual_payment','historical_conversion','unresolved')),
  review_reference varchar(128) NOT NULL CHECK (length(review_reference)>0),
  created_at timestamptz NOT NULL DEFAULT NOW()
);
`;
/** Run in the authorized MAKD tenant database only. A missing table must throw;
 * caller converts any failure to 'unknown', never 'available'.
 * A row in claims takes precedence over the exclusion registry.
 */
export const BINANCE_PAY_READ_AVAILABILITY = `
SELECT CASE
  WHEN $1::uuid IS DISTINCT FROM '${MAKD_CREDIT_COMPANY_ID}'::uuid OR $2::text IS NULL OR $2 !~ '^[A-Za-z0-9_-]{1,128}$' THEN 'unknown'
  WHEN EXISTS (SELECT 1 FROM nexoss_binance_pay_claims WHERE company_id=$1::uuid AND transaction_id=$2) THEN 'claimed'
  WHEN EXISTS (SELECT 1 FROM nexoss_binance_pay_exclusions WHERE company_id=$1::uuid AND transaction_id=$2) THEN 'excluded'
  ELSE 'available' END AS availability
`;

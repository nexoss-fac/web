/** Proposed schema only: not invoked by startup, route registration or migration.
 * Install in the authorized MAKD database after historical manual receipt reconciliation.
 * Inserts of server-verified receipts MUST be in the same transaction as the sale,
 * before number allocation, even when the payment is partial. An annulment must
 * retain the claim. No ON CONFLICT DO NOTHING: a duplicate aborts the whole sale.
 */
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import type { VerifiedBinancePayReceipt } from './binancePay.ts';
import { INVOICE_CHECKOUT_UUID } from '../sales/invoiceCheckout.ts';

export const BINANCE_PAY_CLAIMS_SCHEMA = `
CREATE TABLE IF NOT EXISTS nexoss_binance_pay_claims (
  transaction_id varchar(128) PRIMARY KEY CHECK (transaction_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  company_id uuid NOT NULL CHECK (company_id = '${MAKD_CREDIT_COMPANY_ID}'::uuid),
  sale_id varchar(64) NOT NULL REFERENCES sales_transactions(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  recipient_hash char(64) NOT NULL CHECK (recipient_hash ~ '^[0-9a-f]{64}$'),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  transaction_time timestamptz NOT NULL,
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
  return [
    receipt.transactionId, companyId, saleId, receipt.recipientHash, receipt.amountCents,
    new Date(receipt.transactionTime).toISOString(),
  ] as const;
}
export const BINANCE_PAY_CLAIM_INSERT =
  'INSERT INTO nexoss_binance_pay_claims(transaction_id,company_id,sale_id,recipient_hash,amount_cents,transaction_time) VALUES ($1,$2,$3,$4,$5,$6)';

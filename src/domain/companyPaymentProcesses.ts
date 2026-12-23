import { MAKD_CREDIT_COMPANY_ID } from './makdCreditCompany.ts';
/**
 * Company-specific checkout preferences, not provider credentials/readiness.
 * Existing tenants with no saved preferences retain their historical POS behaviour.
 * Binance Pay is intentionally only an opt-in request; no provider is activated here.
 */
export type CompanyPaymentProcesses = {
  cashea: boolean;
  bdvVerification: boolean;
  binancePayRequested: boolean;
};

export const DEFAULT_COMPANY_PAYMENT_PROCESSES: Readonly<CompanyPaymentProcesses> = Object.freeze({
  cashea: true, bdvVerification: true, binancePayRequested: false,
});

const keys = ['cashea', 'bdvVerification', 'binancePayRequested'] as const;

export function parseCompanyPaymentProcesses(value: unknown): CompanyPaymentProcesses | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).length !== keys.length || keys.some(key => typeof raw[key] !== 'boolean')) return null;
  return {
    cashea: raw.cashea as boolean, bdvVerification: raw.bdvVerification as boolean,
    binancePayRequested: raw.binancePayRequested as boolean,
  };
}

export function resolveCompanyPaymentProcesses(value: unknown): CompanyPaymentProcesses {
  if (value === undefined) return { ...DEFAULT_COMPANY_PAYMENT_PROCESSES };
  // A malformed stored configuration is not permission to enable a process.
  return parseCompanyPaymentProcesses(value) ?? { cashea: false, bdvVerification: false, binancePayRequested: false };
}

export function isCasheaAccount(value: unknown): boolean {
  return typeof value === 'string' && value.toLowerCase().includes('cashea');
}

export function hasCasheaSale(sale: unknown): boolean {
  if (!sale || typeof sale !== 'object') return false;
  const record = sale as Record<string, unknown>;
  return (Array.isArray(record.pagos) && record.pagos.some(payment => payment && typeof payment === 'object' &&
    (isCasheaAccount(payment.cuenta) || isCasheaAccount(payment.metodo)))) ||
    Number(record.total_cashea_pendiente_usd || 0) > 0;
}
export function disabledCasheaForNewSale(value: unknown, sale: unknown): boolean {
  return !resolveCompanyPaymentProcesses(value).cashea && hasCasheaSale(sale);
}

/** Newly registered companies opt in without inheriting global credentials. */
export const NEW_COMPANY_PAYMENT_PROCESSES: Readonly<CompanyPaymentProcesses> = Object.freeze({
  cashea: false, bdvVerification: false, binancePayRequested: false,
});
export function initialCompanyPaymentProcesses(value: unknown): CompanyPaymentProcesses {
  if (value === undefined) return { ...NEW_COMPANY_PAYMENT_PROCESSES };
  const parsed = parseCompanyPaymentProcesses(value);
  if (!parsed) throw new Error('La selección de procesos de cobro debe ser válida.');
  return parsed;
}

/** Explicit preferences never make shared Render credentials available to a new
 * company. MAKD is the existing pilot; it still requires the preexisting BDV
 * configuration/checks. Legacy rows (no preference at all) retain old behaviour
 * until company configuration is saved. A true value is not proof of connection.
 */
export function companyBdvVerificationAvailable(companyId: string, value: unknown): boolean {
  if (value === undefined) return true;
  return companyId === MAKD_CREDIT_COMPANY_ID && resolveCompanyPaymentProcesses(value).bdvVerification;
}

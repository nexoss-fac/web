import type { DailyCashClosure } from '../types.ts';

type ClosureAccount = DailyCashClosure['desglose_cuentas'][number];

/** Use the amount recorded when the closure was made, not today's exchange rate. */
export function formatClosureAccountAmounts(account: ClosureAccount): {
  primary: string;
  secondary: string | null;
} {
  if (account.moneda !== 'Bs') {
    return { primary: `$${account.monto.toFixed(2)}`, secondary: null };
  }
  const primary = `${account.monto.toFixed(2)} Bs`;
  const usd = account.monto_usd;
  // Older closures can lack the equivalent; normalization may represent this as 0.
  // Do not label a nonzero payment as USD 0 or recompute using a current rate.
  if (!Number.isFinite(usd) || (usd === 0 && account.monto !== 0)) {
    return { primary, secondary: 'Equivalente USD no registrado' };
  }
  return { primary, secondary: `$${usd.toFixed(2)} USD` };
}

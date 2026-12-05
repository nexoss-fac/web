export type CasheaInitialInput =
  | { mode: 'percent'; value: number }
  | { mode: 'usd'; value: string };

export function calculateCasheaSplit(totalUsd: number, input: CasheaInitialInput, installments: 3 | 6) {
  const totalCents = Math.round(totalUsd * 100);
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) return null;

  let initialCents: number;
  if (input.mode === 'usd') {
    const value = input.value.trim().replace(',', '.');
    if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
    const [whole, fraction = ''] = value.split('.');
    initialCents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  } else {
    if (!Number.isFinite(input.value) || input.value < 0 || input.value > 99) return null;
    initialCents = Math.round(totalCents * input.value / 100);
  }
  if (!Number.isSafeInteger(initialCents) || initialCents >= totalCents) return null;

  const pendingCents = totalCents - initialCents;
  return {
    initialUsd: initialCents / 100,
    pendingUsd: pendingCents / 100,
    installmentUsd: Math.round(pendingCents / installments) / 100,
    initialPercent: input.mode === 'percent' ? input.value : Number((initialCents / totalCents * 100).toFixed(2)),
  };
}

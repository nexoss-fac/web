/** Freight from a separate source document, expressed in the supplier invoice currency.
 * No recoverable VAT is included in the capitalizable amount. */
export type LandedFreight = { amount: number; carrier: string; reference: string };
export type FreightBasis = { lineTotal: number; taxAmount: number };

export function normalizeLandedFreight(input: unknown): LandedFreight | null {
  if (input == null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('Flete inválido.');
  const value = input as Partial<LandedFreight>;
  if (typeof value.amount !== 'number' || !Number.isFinite(value.amount) || value.amount <= 0
      || value.amount > 100_000_000 || Math.abs(value.amount * 100 - Math.round(value.amount * 100)) > 0.00001) {
    throw new Error('El importe del flete debe ser positivo y tener hasta dos decimales.');
  }
  const carrier = typeof value.carrier === 'string' ? value.carrier.trim() : '';
  const reference = typeof value.reference === 'string' ? value.reference.trim() : '';
  if (!/[\p{L}\p{N}]/u.test(carrier) || carrier.length > 180 || !reference || reference.length > 100 || !/[a-z\d]/i.test(reference)) {
    throw new Error('Indica el transportista y el número de su comprobante de flete.');
  }
  return { amount: Math.round(value.amount * 100) / 100, carrier, reference };
}

/** Allocate exact cents by line value excluding recoverable invoice tax.
 * Integer arithmetic and stable index order keep the sum exact even with odd cents. */
export function allocateLandedFreight(lines: FreightBasis[], amount: number): number[] {
  if (!Number.isFinite(amount) || amount < 0 || amount > 100_000_000 || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.00001) {
    throw new Error('Importe del flete inválido.');
  }
  const bases = lines.map(line => {
    const net = line.lineTotal - line.taxAmount;
    if (!Number.isFinite(net) || net < 0 || !Number.isSafeInteger(Math.round(net * 10000))) throw new Error('Base del renglón de compra inválida.');
    return BigInt(Math.round(net * 10000));
  });
  const total = bases.reduce((sum, value) => sum + value, 0n);
  if (!amount) return bases.map(() => 0);
  if (total <= 0n) throw new Error('El flete requiere una base de mercancía positiva.');
  const cents = BigInt(Math.round(amount * 100));
  const shares = bases.map((basis, index) => ({
    index, cents: cents * basis / total, remainder: cents * basis % total
  }));
  let remaining = cents - shares.reduce((sum, share) => sum + share.cents, 0n);
  const ranked = [...shares].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (const share of ranked) {
    if (!remaining) break;
    share.cents++;
    remaining--;
  }
  return shares.map(share => Number(share.cents) / 100);
}

export function freightDuplicateKey(freight: LandedFreight): string {
  const normalize = (value: string) => value.normalize('NFKC').toLocaleUpperCase('es').replace(/[^\p{L}\p{N}]/gu, '');
  return JSON.stringify([normalize(freight.carrier), normalize(freight.reference)]);
}

export const RECONCILIATION_BANK_OPTIONS = [
  { code: '0102', label: 'Banco de Venezuela (0102)', aliases: ['Venezuela', 'BDV'] },
  { code: '0134', label: 'Banesco (0134)', aliases: ['Banesco'] },
  { code: '0105', label: 'Mercantil (0105)', aliases: ['Mercantil'] },
  { code: '0108', label: 'BBVA Provincial (0108)', aliases: ['Provincial', 'BBVA'] },
  { code: '0114', label: 'Bancaribe (0114)', aliases: ['Bancaribe'] },
  { code: '0191', label: 'Banco Nacional de Crédito (0191)', aliases: ['BNC', 'Banco Nacional de Credito'] },
] as const;

const normalizeBank = (value: string) => value.normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function matchesReconciliationBank(bank: string, filter: string): boolean {
  if (filter === 'todos') return true;
  const option = RECONCILIATION_BANK_OPTIONS.find(entry => entry.code === filter);
  if (!option) return false;
  const normalized = normalizeBank(bank);
  const codes = normalized.match(/\b\d{4}\b/g);
  if (codes?.length) return codes.length === 1 && codes[0] === filter;
  if (filter === '0191' && /\b(?:bod|descuento)\b/.test(normalized)) return false;
  return option.aliases.some(alias => new RegExp('\\b' + normalizeBank(alias) + '\\b').test(normalized));
}

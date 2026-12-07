type Output = { id: string; name: string };

export function productionLotCodes(batch: string, outputs: readonly Output[]) {
  // A package size is used only when it is explicit in the historical output name.
  // Never infer it from the generic inventory unit (e.g. "gr").
  const sizeKeys = outputs.map(({ name }) => {
    const matches = [...name.matchAll(/(?:^|[^\p{L}\p{N}.,])([1-9]\d{0,6})\s*(kg|g)(?![\p{L}\p{N}])/giu)];
    if (matches.length !== 1) return null;
    const [, count, unit] = matches[0];
    const grams = Number(count) * (unit.toLowerCase() === 'kg' ? 1000 : 1);
    return grams % 1000 === 0 ? `${grams / 1000}KG` : `${grams}G`;
  });
  const stable = [...outputs].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return new Map(outputs.map(({ id }, index) => {
    const size = sizeKeys[index];
    const suffix = size && sizeKeys.filter(key => key === size).length === 1
      ? size : `P${String(stable.findIndex(output => output.id === id) + 1).padStart(2, '0')}`;
    return [id, `${batch}-${suffix}`];
  }));
}

export type LabelLot = {
  id: string; batch_code: string; expires_on: string | null; released_at: string | null;
  produced_on?: string | null;
  data: { outputs: Output[] };
};

type PrintableLot = LabelLot & { expires_on: string; released_at: string };

export function eligibleLabelLots(batches: readonly LabelLot[], productId: string, today: string): PrintableLot[] {
  return batches.filter((b): b is PrintableLot => Boolean(b.released_at &&
    b.expires_on && /^\d{4}-\d{2}-\d{2}$/.test(b.expires_on) &&
    b.expires_on >= today && b.data?.outputs?.some(o => o.id === productId)))
    .sort((a,b) => a.expires_on.localeCompare(b.expires_on) || a.batch_code.localeCompare(b.batch_code));
}

export function formatProductionLabelDate(date?: string | null): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const time = Date.parse(date);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0,10) !== date) return null;
  return date.split('-').reverse().join('/');
}

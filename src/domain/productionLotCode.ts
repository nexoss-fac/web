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

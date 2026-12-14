// Keep scanned strings intact for storage; this key is only for catalog matching.
export function barcodeMatchKey(value: unknown): string {
  const code = String(value ?? '').replace(/\s+/g, '').toUpperCase();
  return /^0[0-9]{12}$/.test(code) ? code.slice(1) : code;
}

export function findProductsByBarcode<T extends { activo?: boolean; codigo_barras?: string | null }>(
  products: readonly T[], code: string,
): T[] {
  const key = barcodeMatchKey(code);
  return key ? products.filter(product => product.activo && barcodeMatchKey(product.codigo_barras) === key) : [];
}

export function validRegistrationBarcode(value: string): boolean {
  if (!/^(?:\d{8}|\d{12,14})$/.test(value)) return false;
  const sum = Array.from(value).reverse().reduce((total, digit, index) =>
    total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return sum % 10 === 0;
}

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

export type BarcodeObservation = { key: string; time: number };

// A live camera can produce a valid checksum on the wrong pattern. Do not use
// a single frame: require a second, separate observation of the same code.
export function observeCameraBarcode(previous: BarcodeObservation | null, code: string, time: number) {
  const key = barcodeMatchKey(code);
  return {
    next: { key, time },
    confirmed: !!key && previous?.key === key && time > previous.time && time - previous.time <= 2000,
  };
}

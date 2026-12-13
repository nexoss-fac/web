export const FITGURT_ORDER_PICKER_COMPANY_ID = 'd20b38eb-6cea-4b5f-85f1-b89b084e3a44';
export const isOrderManufacturing = (industry: string) => industry === 'manufacturing' || industry === 'food_manufacturing';
export const hasOrderPickers = (companyId: string, industry: string = '', hasExistingOrders = false) =>
  companyId === FITGURT_ORDER_PICKER_COMPANY_ID || (isOrderManufacturing(industry) && hasExistingOrders);

export type OrderCatalogProduct = { id: string; name: string; sku: string; presentation: string };
export type OrderProductLine = OrderCatalogProduct & { quantity: number };
export const MAX_ORDER_QUANTITY = 100000;
export const MAX_ORDER_LINES = 100;

export function orderQuantity(value: string | number) {
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
  const qty = Number(value);
  return Number.isSafeInteger(qty) && qty > 0 && qty <= MAX_ORDER_QUANTITY ? qty : null;
}

export function addOrderProduct(lines: OrderProductLine[], product: OrderCatalogProduct, quantity: string | number): OrderProductLine[] | null {
  const qty = orderQuantity(quantity);
  if (!product.id || qty === null) return null;
  const existing = lines.find(line => line.id === product.id);
  if (!existing) return lines.length < MAX_ORDER_LINES ? [...lines, { ...product, quantity: qty }] : null;
  const combined = orderQuantity(existing.quantity + qty);
  return combined === null ? null : lines.map(line => line.id === product.id ? { ...line, quantity: combined } : line);
}

export function productOrderLabel(product: OrderCatalogProduct) {
  const alreadyNamed=product.presentation && product.name.toLocaleLowerCase('es').includes(product.presentation.toLocaleLowerCase('es'));
  return [product.name, product.presentation && !alreadyNamed ? product.presentation : '', product.sku].filter(Boolean).join(' · ');
}

export function parseManualOrderLines(value: string) {
  return value.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const match = /^(.*?)(?:\s*[xX*]\s*(\d+))?$/.exec(line);
    const name=(match?.[1]??line).trim();
    const quantity=orderQuantity(match?.[2]??1);
    return name && quantity!==null ? { name, quantity } : null;
  });
}

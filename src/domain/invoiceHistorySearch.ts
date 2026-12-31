import type { Sale, ShoeProduct } from '../types';

// Search only the already-authorized invoice records. Do not fetch or persist
// customer data, or alter the financial/reporting dataset.
function normalize(value: unknown): string {
  return String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function compact(value: unknown): string {
  return normalize(value).replace(/\s+/g, '');
}

function documentDigits(value: unknown): string {
  return compact(value).replace(/^[vejg](?=\d)/, '');
}

type ProductAlias = Pick<ShoeProduct, 'id' | 'nombre' | 'marca' | 'modelo' | 'sku'>;

export function searchInvoiceHistory(sales: readonly Sale[], query: string, products: readonly ProductAlias[] = []): Sale[] {
  const rawTerms = query.trim().split(/\s+/).filter(term => normalize(term));
  if (rawTerms.length === 0) return [...sales];

  const terms = rawTerms.map(raw => ({
    normalized: normalize(raw),
    compact: compact(raw),
    numeric: /\d/.test(raw),
    document: documentDigits(raw),
  }));

  // Match renamed products by immutable product ID, while showing the original
  // invoiced description. Do not index photographs, prices or other records.
  const productAliases = new Map(products.map(product => [product.id, product]));
  return sales.filter(sale => {
    const items = Array.isArray(sale.items) ? sale.items : [];
    const payments = Array.isArray(sale.pagos) ? sale.pagos : [];
    const casheaPayments = Array.isArray(sale.cashea_abonos) ? sale.cashea_abonos : [];
    const aliases = items.map(item => productAliases.get(item.producto_id)).filter((product): product is ProductAlias => !!product);
    const identifiers = [
      sale.numero_factura, sale.cliente_rif, sale.cliente_telefono, sale.orden_entrega,
      ...items.map(item => item.sku),
      ...aliases.map(product => product.sku),
      ...payments.flatMap(payment => [payment.referencia, payment.referencia_pos, payment.referencia_bancaria]),
      ...casheaPayments.flatMap(payment => [payment.referencia, payment.factura, payment.orden]),
    ].map(compact).filter(Boolean);
    const doc = documentDigits(sale.cliente_rif);
    const fields = [
      sale.numero_factura, sale.cliente_nombre, sale.cliente_apellido,
      sale.cliente_rif, sale.cliente_telefono, sale.orden_entrega,
      sale.condicion_pago, sale.estado, sale.fecha,
      ...items.flatMap(item => [item.nombre_producto, item.marca, item.sku, 'talla ' + (item.talla ?? '')]),
      ...aliases.flatMap(product => [product.nombre, product.marca, product.modelo, product.sku]),
      ...payments.flatMap(payment => [payment.cuenta, payment.referencia, payment.referencia_pos, payment.referencia_bancaria]),
      ...casheaPayments.flatMap(payment => [payment.referencia, payment.factura, payment.orden]),
    ].map(normalize).filter(Boolean);

    return terms.every(term =>
      fields.some(field => field.includes(term.normalized)) ||
      (term.numeric && identifiers.some(id => id.includes(term.compact))) ||
      (term.numeric && !!doc && /^[0-9]+$/.test(term.document) && doc.includes(term.document))
    );
  });
}

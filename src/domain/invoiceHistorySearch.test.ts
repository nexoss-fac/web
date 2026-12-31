import test from 'node:test';
import assert from 'node:assert/strict';
import type { Sale } from '../types.ts';
import { searchInvoiceHistory } from './invoiceHistorySearch.ts';
import { countsTowardsSaleRevenue } from './saleRevenue.ts';

const makeSale = (overrides: Partial<Sale>): Sale => ({
  id: 'invoice-one', numero_factura: 'MK-000123', cliente_nombre: 'María Elena',
  cliente_apellido: 'Gómez', cliente_rif: '12345678', cliente_telefono: '04140000001',
  items: [{ producto_id: 'product-1', nombre_producto: 'Calzado deportivo negro', talla: '42',
    sku: 'RUN-NG-42', marca: 'Marca', cantidad: 1, precio_unitario: 60, costo_unitario: 16, subtotal: 60 }],
  subtotal_usd: 60, descuento_usd: 0, aplica_iva: false, porcentaje_iva: 0, iva_monto_usd: 0,
  total_usd: 60, total_bs: 100, costo_total_usd: 16, ganancia_neta_usd: 44,
  tasa_cambio: 100/60, pagos: [{ id: 'pay-a', cuenta: 'Punto de Venta', moneda: 'Bs',
    monto: 100, tasa: 100/60, monto_equivalente_usd: 60, referencia_pos: '000465' }],
  fecha: '2026-12-31T10:00:00-04:00', created_at: '2026-12-31T10:00:00-04:00',
  usuario: 'demo', estado: 'completada', ...overrides,
});
const first = makeSale({});
const second = makeSale({id:'invoice-two', numero_factura:'MN-000115', cliente_nombre:'Súper Comercio', cliente_apellido:'',
  cliente_rif:'J-10000000-1', cliente_telefono: '04140000002', estado:'anulada', fecha:'2026-11-02', items:[], pagos:[]});
const invoices = [first, second];
const ids = (query: string, scoped = invoices) => searchInvoiceHistory(scoped, query).map(sale => sale.id);

test('matches customer with accents, words in any order and partial names', () => {
  assert.deepEqual(ids('GOMEZ maria'), ['invoice-one']);
  assert.deepEqual(ids('maria elen'), ['invoice-one']);
  assert.deepEqual(ids('super comercio'), ['invoice-two']);
});
test('matches cédula/RIF with formatting, prefix and leading zeros in factura', () => {
  assert.deepEqual(ids('V-12.345.678'), ['invoice-one']);
  assert.deepEqual(ids('J100000001'), ['invoice-two']);
  assert.deepEqual(ids('MK-000123'), ['invoice-one']);
  assert.deepEqual(ids('000115'), ['invoice-two']);
});
test('matches historic item, SKU, talla and voucher', () => {
  assert.deepEqual(ids('deportivo talla 42'), ['invoice-one']);
  assert.deepEqual(ids('RUN-NG-42'), ['invoice-one']);
  assert.deepEqual(ids('000465'), ['invoice-one']);
  assert.deepEqual(ids('punto venta'), ['invoice-one']);
  assert.deepEqual(ids('0414-0000001'), ['invoice-one']);
});
test('searches renamed products by authorized immutable ID without modifying historical records', () => {
  const aliases = [{id:'product-1',nombre:'Nuevo Nombre',marca:'Marca',modelo:'Modelo Z',sku:'NEW-Z-42'}];
  assert.deepEqual(searchInvoiceHistory(invoices,'nuevo nombre',aliases).map(s=>s.id), ['invoice-one']);
  assert.deepEqual(searchInvoiceHistory(invoices,'modelo z',aliases).map(s=>s.id), ['invoice-one']);
  assert.equal(first.items[0].nombre_producto,'Calzado deportivo negro');
});
test('works within supplied period/payment subset; no cross-tenant fetch or mutation', () => {
  assert.deepEqual(ids('super', [first]), []);
  assert.deepEqual(ids('super', invoices), ['invoice-two']);
  assert.deepEqual(ids('   '), ['invoice-one','invoice-two']);
  assert.deepEqual(ids('inexistente'), []);
  assert.equal(invoices.filter(countsTowardsSaleRevenue).length, 1);
  assert.deepEqual(invoices.map(s=>s.total_usd), [60,60]);
});

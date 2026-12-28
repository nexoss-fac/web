import { FITGURT_DELIVERY_COMPANY_ID } from '../../src/domain/commercialDeliveryDate.ts';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerSalesRoutes, type SalesRouteDeps } from './salesRoutes.ts';

type Handler = (req: any, res: any) => Promise<void> | void;

function setup(overrides: Partial<SalesRouteDeps> = {}) {
  const routes = new Map<string, Handler>();
  const app: any = {};
  for (const method of ['get', 'post', 'patch', 'put']) app[method] = (path: string, handler: Handler) => routes.set(`${method.toUpperCase()} ${path}`, handler);
  let store: any = {
    sales: [],
    products: [{ id: 'p1', sku: 'S1', nombre: 'Zapato', talla: '40', stock: 5 }],
    accounts: [{ id: 'a1', nombre: 'Zelle', moneda: 'USD', saldo: 0 }],
  };
  const deps: SalesRouteDeps = {
    readServerStore: () => store,
    writeServerStore: (state) => { store = state; },
    readLocalSales: () => store.sales,
    getNeonSql: () => null,
    normalizeSales: (rows) => rows,
    updateSale: async () => undefined,
    voidSale: async () => ({ ok: true, items: [] }),
    ...overrides,
  };
  registerSalesRoutes(app, deps);
  return { routes, getStore: () => store };
}

async function call(handler: Handler, req: Record<string, unknown>) {
  const result: { status: number; body: any } = { status: 200, body: undefined };
  const res: any = { set() { return res; }, status(code: number) { result.status = code; return res; }, json(body: unknown) { result.body = body; return res; } };
  await handler({ body: {}, params: {}, ...req }, res);
  return result;
}

const sale = (over: Record<string, unknown> = {}) => ({
  id: 'v1', numero_factura: 'F-1', cliente_nombre: 'Ana', estado: 'completada',
  items: [{ producto_id: 'p1', sku: 'S1', nombre_producto: 'Zapato', talla: '40', cantidad: 2, precio_unitario: 50, costo_unitario: 30, subtotal: 100 }],
  subtotal_usd: 100, descuento_usd: 0, aplica_iva: false, iva_incluido: false, porcentaje_iva: 0, iva_monto_usd: 0,
  total_usd: 100, total_bs: 4000, tasa_cambio: 40, costo_total_usd: 60, ganancia_neta_usd: 40,
  pagos: [{ cuenta: 'Zelle', monto: 100 }], fecha: '2026-10-15T10:00:00Z', usuario: 'Cajera',
  ...over,
});

test('POST /api/sales guarda una venta válida y descuenta stock', async () => {
  const { routes, getStore } = setup();
  const r = await call(routes.get('POST /api/sales')!, { body: sale() });
  assert.equal(r.status, 200);
  assert.equal(r.body.saved, true);
  assert.equal(getStore().products[0].stock, 3);
});

test('POST /api/sales rechaza totales manipulados y no toca el stock', async () => {
  const { routes, getStore } = setup();
  const r = await call(routes.get('POST /api/sales')!, { body: sale({ total_usd: 1, total_bs: 40, ganancia_neta_usd: -59 }) });
  assert.equal(r.status, 400);
  assert.equal(r.body.saved, false);
  assert.equal(getStore().products[0].stock, 5);
  assert.equal(getStore().sales.length, 0);
});

test('el doble envío de la misma venta no descuenta el stock dos veces', async () => {
  const { routes, getStore } = setup();
  const post = routes.get('POST /api/sales')!;
  await call(post, { body: sale() });
  await call(post, { body: sale() });
  assert.equal(getStore().products[0].stock, 3);
  assert.equal(getStore().sales.length, 1);
});

test('POST /api/sales rechaza un número de factura duplicado en la misma empresa', async () => {
  const duplicateSql: any = async (strings: TemplateStringsArray) => {
    if (/SELECT id FROM sales_transactions/.test(strings.join(' '))) return [{ id: 'otra-venta' }];
    return [];
  };
  duplicateSql.transaction = async () => [];
  const { routes, getStore } = setup({ getNeonSql: () => duplicateSql });
  const response = await call(routes.get('POST /api/sales')!, { body: sale({ id: 'venta-duplicada', numero_factura: 'MK-000001' }) });
  assert.equal(response.status, 409);
  assert.equal(response.body.saved, false);
  assert.equal(getStore().sales.length, 0);
});

test('si Neon falla responde 502 con saved:false en lugar de saved:true', async () => {
  const failingSql: any = async () => { throw new Error('Neon caído'); };
  failingSql.transaction = async () => { throw new Error('Neon caído'); };
  const { routes } = setup({ getNeonSql: () => failingSql });
  const r = await call(routes.get('POST /api/sales')!, { body: sale() });
  assert.equal(r.status, 502);
  assert.equal(r.body.saved, false);
});

test('PATCH solo actualiza campos permitidos y devuelve 404 si no existe', async () => {
  const { routes, getStore } = setup();
  await call(routes.get('POST /api/sales')!, { body: sale() });
  const ok = await call(routes.get('PATCH /api/sales/:id')!, { params: { id: 'v1' }, body: { notas: 'cobrado', total_usd: 1 } });
  assert.equal(ok.body.success, true);
  assert.equal(getStore().sales[0].notas, 'cobrado');
  assert.equal(getStore().sales[0].total_usd, 100);
  const missing = await call(routes.get('PATCH /api/sales/:id')!, { params: { id: 'nada' }, body: {} });
  assert.equal(missing.status, 404);
});

test('anular devuelve stock una sola vez en modo local', async () => {
  const { routes, getStore } = setup();
  await call(routes.get('POST /api/sales')!, { body: sale() });
  const first = await call(routes.get('POST /api/sales/:id/void')!, { params: { id: 'v1' }, body: { motivo: 'error' } });
  assert.equal(first.body.success, true);
  assert.equal(getStore().products[0].stock, 5);
  const again = await call(routes.get('POST /api/sales/:id/void')!, { params: { id: 'v1' }, body: {} });
  assert.equal(again.body.alreadyVoided, true);
  assert.equal(getStore().products[0].stock, 5);
});

test('PATCH guarda los abonos Cashea en el almacén local', async () => {
  const { routes, getStore } = setup();
  await call(routes.get('POST /api/sales')!, { body: sale() });
  const abonos = [{ id: 'a1', referencia: 'REF-1', monto_usd: 25 }];
  const r = await call(routes.get('PATCH /api/sales/:id')!, { params: { id: 'v1' }, body: { cashea_abonos: abonos, estado_cashea: 'conciliado_parcial' } });
  assert.equal(r.body.success, true);
  assert.deepEqual(getStore().sales[0].cashea_abonos, abonos);
});

test('PATCH avisa con 502 si Neon falla en lugar de responder success', async () => {
  const sqlOk: any = async () => [];
  sqlOk.transaction = async () => [];
  const { routes } = setup({ getNeonSql: () => sqlOk });
  await call(routes.get('POST /api/sales')!, { body: sale() });
  const failing = setup({ getNeonSql: () => sqlOk, updateSale: async () => { throw new Error('Neon caído'); } });
  await call(failing.routes.get('POST /api/sales')!, { body: sale() });
  const r = await call(failing.routes.get('PATCH /api/sales/:id')!, { params: { id: 'v1' }, body: { estado_cashea: 'conciliado_total' } });
  assert.equal(r.status, 502);
  assert.equal(r.body.success, false);
  assert.equal(r.body.localSaved, true);
});

test('PATCH de Cashea falla de forma segura si la base no confirma el cambio', async () => {
  const sqlOk: any = async () => [];
  sqlOk.transaction = async () => [];
  const { routes } = setup({ getNeonSql: () => sqlOk });
  await call(routes.get('POST /api/sales')!, { body: sale() });
  const failing = setup({ getNeonSql: () => sqlOk, updateSale: async () => { throw new Error('Neon caído'); } });
  await call(failing.routes.get('POST /api/sales')!, { body: sale() });
  const r = await tenantStorageContext.run({companyId:MAKD_CREDIT_COMPANY_ID, uid:'qa', role:'owner', industryTemplate:'footwear'}, () => call(failing.routes.get('PATCH /api/sales/:id')!, { params: { id: 'v1' }, body: { estado_cashea: 'conciliado_total' } }));
  assert.equal(r.status, 502);
  assert.equal(r.body.success, false);
  assert.equal(r.body.localSaved, undefined);
  assert.notEqual(failing.getStore().sales[0].estado_cashea, 'conciliado_total');
});

test('avisa una sola vez por venta nueva y no al reenviarla', async () => {
  const notified: string[] = [];
  const { routes } = setup({ onSaleRegistered: (s) => notified.push(s.id) });
  const post = routes.get('POST /api/sales')!;
  await call(post, { body: sale() });
  await call(post, { body: sale() });
  assert.deepEqual(notified, ['v1']);
});

test('no avisa si la venta fue rechazada por totales inválidos', async () => {
  const notified: string[] = [];
  const { routes } = setup({ onSaleRegistered: (s) => notified.push(s.id) });
  await call(routes.get('POST /api/sales')!, { body: sale({ total_usd: 1, total_bs: 40, ganancia_neta_usd: -59 }) });
  assert.deepEqual(notified, []);
});

test('si Neon falla no avisa, y el reintento exitoso sí avisa una vez', async () => {
  const notified: string[] = [];
  let neonUp = false;
  const sqlFake: any = async () => [];
  sqlFake.transaction = async () => { if (!neonUp) throw new Error('Neon caído'); return []; };
  const { routes } = setup({ getNeonSql: () => sqlFake, onSaleRegistered: (s) => notified.push(s.id) });
  const post = routes.get('POST /api/sales')!;
  const first = await call(post, { body: sale() });
  assert.equal(first.status, 502);
  assert.deepEqual(notified, []);
  neonUp = true;
  const retry = await call(post, { body: sale() });
  assert.equal(retry.body.saved, true);
  assert.deepEqual(notified, ['v1']);
});

test('un error al preparar el aviso no impide guardar la venta', async () => {
  const { routes, getStore } = setup({ onSaleRegistered: () => { throw new Error('falla del aviso'); } });
  const r = await call(routes.get('POST /api/sales')!, { body: sale() });
  assert.equal(r.body.saved, true);
  assert.equal(getStore().sales.length, 1);
});

test('una transferencia válida queda en factura, sin sumar saldo a caja ni simular conciliación', async () => {
  const { routes, getStore } = setup();
  const post = routes.get('POST /api/sales')!;
  const transfer = { cuenta:'Transferencia bancaria', banco_receptor:'BNC', referencia:'1234',
    moneda:'Bs', monto:4000, monto_equivalente_usd:100, tasa:40 };
  getStore().accounts.push({id:'bank-label',nombre:'Transferencia bancaria',moneda:'Bs',saldo:0});
  const invalid = await call(post, { body: sale({ pagos:[{...transfer, referencia:''}] }) });
  assert.equal(invalid.status, 400);
  assert.equal(getStore().sales.length, 0);
  assert.equal(getStore().products[0].stock, 5);
  const valid = await call(post, { body: sale({ pagos:[transfer] }) });
  assert.equal(valid.body.saved, true);
  assert.equal(getStore().sales[0].pagos[0].banco_receptor, 'BNC');
  assert.equal(getStore().accounts[1].saldo, 0);
  assert.equal(getStore().products[0].stock, 3);
});

test('la caja no emite sin un identificador estable para reintentar', async () => {
  const postgres = async () => [];
  const { routes, getStore } = setup({ requireInvoiceCheckout: true, getNeonSql: () => postgres });
  const result = await call(routes.get('POST /api/sales')!, { body: sale({ numero_factura: '' }) });
  assert.equal(result.status, 409);
  assert.equal(getStore().sales.length, 0);
  assert.equal(getStore().products[0].stock, 5);
});

test('la asignación ocurre dentro del INSERT; factura, inventario y aviso ven el mismo número', async () => {
  const id = '00000000-0000-4000-a000-000000000001';
  const calls: string[][] = [], notices: string[] = [];
  const postgres = Object.assign((parts: TemplateStringsArray, ...values: unknown[]) => {
    const query = parts.reduce((s, piece, n) => s + (n > 0 ? String(values[n - 1] ?? 'NULL') : '') + piece, '').trim();
    if (/^SELECT (id FROM|\* FROM|1 FROM)/.test(query)) return Promise.resolve([]);
    return query;
  }, {
    transaction: async (statements: string[]) => { calls.push(statements); return [[{ numero_factura: 'MK-000105' }]]; },
  });
  const ctx = setup({ requireInvoiceCheckout: true, getNeonSql: () => postgres, onSaleRegistered: value => notices.push(value.numero_factura) });
  const response = await call(ctx.routes.get('POST /api/sales')!, { body: sale({ id, numero_factura: '' }) });
  assert.equal(response.body.saved, true);
  assert.equal(response.body.numero_factura, 'MK-000105');
  assert.equal(ctx.getStore().sales[0].numero_factura, 'MK-000105');
  assert.deepEqual(notices, ['MK-000105']);
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /INSERT INTO sales_transactions/);
  assert.match(calls[0][0], /nexoss_invoice_checkout.*issue-direct/);
  assert.match(calls[0].join('\n'), /UPDATE shoe_products/);
});

test('mismo UUID tras fallo concurrente devuelve comprobante anterior sin tocar inventario local', async () => {
  const id = '00000000-0000-4000-a000-000000000002';
  const actual = sale({ id, numero_factura: 'MK-000108' });
  let committed = false;
  const postgres = Object.assign((parts: TemplateStringsArray) => {
    const query = parts.join('?').trim();
    if (/^SELECT (\* FROM|1 FROM)/.test(query)) return Promise.resolve(committed ? [actual] : []);
    return query;
  }, {
    transaction: async () => { committed = true; throw Object.assign(new Error('duplicate id'), { code: '23505' }); },
  });
  const ctx = setup({
    requireInvoiceCheckout: true, getNeonSql: () => postgres,
    writeServerStore: () => assert.fail('No debe volver a aplicar efectos locales'),
    onSaleRegistered: () => assert.fail('No debe reenviar aviso'),
  });
  const response = await call(ctx.routes.get('POST /api/sales')!, { body: sale({ id, numero_factura: '' }) });
  assert.equal(response.body.alreadySaved, true);
  assert.equal(response.body.numero_factura, 'MK-000108');
  assert.deepEqual(response.body.sale, actual);
  assert.equal(ctx.getStore().products[0].stock, 5);
});

test('reserva histórica ajena se conserva, administración recibe opción de recuperación', async () => {
  const id = '00000000-0000-4000-a000-000000000003';
  const hold = { numero_factura: 'MK-094660', revision: 'abc' };
  const postgres = Object.assign((parts: TemplateStringsArray) => {
    const query = parts.join('?').trim();
    if (/^SELECT (\* FROM|1 FROM)/.test(query)) return Promise.resolve([]);
    if (/^SELECT checkout_invoice/.test(query)) return Promise.resolve([hold]);
    return query;
  }, { transaction: async () => { throw Object.assign(new Error('reserva histórica'), { code: 'P0101' }); } });
  const ctx = setup({ requireInvoiceCheckout: true, getNeonSql: () => postgres, writeServerStore: () => assert.fail('No se debe guardar') });
  const request = { body: sale({ id, numero_factura: '' }) };
  const handler = ctx.routes.get('POST /api/sales')!;
  const owner = await tenantStorageContext.run({ companyId: MAKD_CREDIT_COMPANY_ID, role: 'owner', uid: 'qa' } as any, () => call(handler, request));
  assert.equal(owner.status, 409);
  assert.deepEqual(owner.body.recovery, hold);
  const cashier = await tenantStorageContext.run({ companyId: MAKD_CREDIT_COMPANY_ID, role: 'cashier', uid: 'qa' } as any, () => call(handler, request));
  assert.equal(cashier.status, 409);
  assert.equal(cashier.body.recovery, undefined);
  assert.equal(ctx.getStore().sales.length, 0);
});

test('POST /api/sales conserva el voucher del punto y no descuenta stock si falta', async () => {
  const { routes, getStore } = setup();
  const post = routes.get('POST /api/sales')!;
  const payment = { cuenta: 'Punto de Venta', moneda: 'Bs', monto: 4000, monto_equivalente_usd: 100 };
  const rejected = await call(post, { body: sale({ pagos: [payment] }) });
  assert.equal(rejected.status, 400);
  assert.equal(getStore().products[0].stock, 5);
  const accepted = await call(post, { body: sale({ pagos: [{ ...payment, referencia_pos: '000006-XY' }] }) });
  assert.equal(accepted.body.saved, true);
  assert.equal(getStore().sales[0].pagos[0].referencia_pos, '000006-XY');
  assert.equal(getStore().sales[0].pagos[0].referencia, undefined);
});

test('rectificación MN: solo propietario de Macizo con declaración expresa', async () => {
  let calls = 0;
  const { routes } = setup({ getNeonSql: () => async (query: TemplateStringsArray, ...values: unknown[]) => {
    calls++;
    assert.match(query.join(' '), /nexoss_rectify_unprinted_mn/);
    assert.deepEqual(values, ['12345678-1234-4234-8234-123456789abc','MN-000115','owner-id','Validado en el libro de ventas',947.4]);
    return [{ invoice: 'MN-000115', already_saved: false }];
  } });
  const handler = routes.get('POST /api/sales/:id/rectify-unprinted')!;
  const body = { invoice:'MN-000115', reason:'Validado en el libro de ventas', unprinted:true, rate:947.4 };
  const params = { id:'12345678-1234-4234-8234-123456789abc' };
  const owner = { companyId:FITGURT_DELIVERY_COMPANY_ID, role:'owner', uid:'owner-id' };
  for (const tenant of [undefined, {...owner,role:'admin'}, {...owner,role:'cashier'}, {...owner,companyId:MAKD_CREDIT_COMPANY_ID}]) {
    assert.equal((await call(handler,{tenant,params,body})).status,403);
  }
  assert.equal((await call(handler,{tenant:owner,params,body:{...body,unprinted:false}})).status,400);
  assert.equal(calls,0);
  const result = await call(handler,{tenant:owner,params,body});
  assert.equal(result.status,200);
  assert.deepEqual(result.body,{success:true,invoice:'MN-000115',alreadySaved:false});
  assert.equal(calls,1);
});

test('plazo de 7 días se guarda en la misma transacción que el folio, solo para Fitgurt a crédito', async () => {
  const id = '00000000-0000-4000-a000-000000000007';
  const calls: string[][] = [];
  let schemaChecks = 0;
  const postgres = Object.assign((parts: TemplateStringsArray, ...values: unknown[]) => {
    const query = parts.reduce((s, piece, n) => s + (n > 0 ? String(values[n - 1] ?? 'NULL') : '') + piece, '').trim();
    if (/^SELECT (id FROM|\* FROM|1 FROM)/.test(query)) return Promise.resolve([]);
    return query;
  }, {
    transaction: async (statements: string[]) => { calls.push(statements); return [[{ numero_factura: 'MN-000116' }]]; },
  });
  const ctx = setup({ requireInvoiceCheckout: true, getNeonSql: () => postgres, initInvoicePrintSchema: async () => {schemaChecks++;} });
  const data = { id, numero_factura: '', plazo_credito_dias: 7, condicion_pago: 'credito', pagos: [] };
  const member = { companyId: FITGURT_DELIVERY_COMPANY_ID, uid: 'test', role: 'owner' as const, industryTemplate: 'food_manufacturing' as const, connectionString: 'fake' };
  const execute = (companyId: string, extra: Record<string, unknown> = {}) => tenantStorageContext.run({ ...member, companyId },
    () => call(ctx.routes.get('POST /api/sales')!, { body: sale({ ...data, ...extra }) }));
  assert.equal((await execute('otra-empresa')).status, 400);
  assert.equal((await execute(member.companyId, { condicion_pago: 'contado' })).status, 400);
  assert.equal(calls.length, 0);
  const ok = await execute(member.companyId);
  assert.equal(ok.body.numero_factura, 'MN-000116');
  assert.equal(schemaChecks, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /INSERT INTO sales_transactions/);
  assert.match(calls[0].join('\n'), /SET plazo_credito_dias = 7/);
  assert.match(calls[0].join('\n'), /UPDATE shoe_products/);
});

test('disabled Cashea blocks direct new-sale API before stock changes; other company keeps legacy flow', async () => {
  const one=setup(), two=setup();
  const data=sale({ pagos:[{cuenta:'CASHEA',monto:100}] });
  const denied=await tenantStorageContext.run({
    companyId:'company-a', uid:'cashier-a', role:'cashier', industryTemplate:'footwear',
    paymentProcesses:{cashea:false,bdvVerification:false,binancePayRequested:true},
  },()=>call(one.routes.get('POST /api/sales')!, {body:data}));
  assert.equal(denied.status,403); assert.equal(one.getStore().products[0].stock,5);
  assert.equal(one.getStore().sales.length,0);
  const normal=await tenantStorageContext.run({
    companyId:'company-b',uid:'cashier-b',role:'cashier',industryTemplate:'footwear',
  },()=>call(two.routes.get('POST /api/sales')!,{body:sale()}));
  assert.equal(normal.status,200);assert.equal(two.getStore().products[0].stock,3);
  const forged=await tenantStorageContext.run({
    companyId:'company-a', uid:'cashier-a', role:'cashier', industryTemplate:'footwear',
    paymentProcesses:{cashea:false,bdvVerification:false,binancePayRequested:false},
  },()=>call(one.routes.get('POST /api/sales')!,{body:sale({total_cashea_pendiente_usd:100})}));
  assert.equal(forged.status,403);assert.equal(one.getStore().products[0].stock,5);
  // Historical reads/updates still function with the new-sale preference off.
  await tenantStorageContext.run({
    companyId:'company-b',uid:'owner-b',role:'owner',industryTemplate:'footwear',
    paymentProcesses:{cashea:false,bdvVerification:false,binancePayRequested:false},
  },async()=>{
    const updated=await call(two.routes.get('PATCH /api/sales/:id')!,{params:{id:'v1'},body:{notas:'histórico'}});
    assert.equal(updated.status,200); assert.equal(two.getStore().products[0].stock,3);
    const forged=await call(two.routes.get('PATCH /api/sales/:id')!,{params:{id:'v1'},body:{pagos:[{cuenta:'Cashea',monto:100}]}});
    assert.equal(forged.status,403);
    assert.equal(two.getStore().sales[0].pagos[0].cuenta,'Zelle');
  });
});

// Legacy/local checkout must not turn a non-Cashea sale into a Cashea sale
// via a repeated POST after its company disabled the process.
test('disabled Cashea rejects legacy POST on an existing non-Cashea sale; preserves Cashea history', async () => {
  const ordinary=setup(), historical=setup();
  const ordinaryPost=ordinary.routes.get('POST /api/sales')!;
  const historicalPost=historical.routes.get('POST /api/sales')!;
  await call(ordinaryPost,{body:sale()});
  await call(historicalPost,{body:sale({pagos:[{cuenta:'Cashea',monto:100}],total_cashea_pendiente_usd:100})});
  const tenant={companyId:'company-a',uid:'owner-a',role:'owner' as const,industryTemplate:'footwear' as const,
    paymentProcesses:{cashea:false,bdvVerification:false,binancePayRequested:false}};
  await tenantStorageContext.run(tenant,async()=>{
    const forbidden=await call(ordinaryPost,{body:sale({pagos:[{cuenta:'Cashea',monto:100}],total_cashea_pendiente_usd:100})});
    assert.equal(forbidden.status,403);
    assert.equal(ordinary.getStore().sales[0].pagos[0].cuenta,'Zelle');
    assert.equal(ordinary.getStore().products[0].stock,3);
    assert.equal(historical.getStore().sales.length,1);
    const retained=await call(historicalPost,{body:sale({pagos:[{cuenta:'Cashea',monto:100}],total_cashea_pendiente_usd:100,notas:'histórico'})});
    assert.equal(retained.status,200);
    assert.equal(historical.getStore().products[0].stock,3);
    assert.equal(historical.getStore().sales[0].notas,'histórico');
  });
});

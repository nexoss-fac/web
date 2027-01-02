import type { AccountBalance, CurrencyPurchase } from '../../src/types.ts';

export class CurrencyConversionError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
export type CurrencyConversionSnapshot = {
  accounts: AccountBalance[];
  currencyPurchases: CurrencyPurchase[];
  revision: number;
};
type Sql = (strings: TemplateStringsArray, ...params: any[]) => Promise<any[]>;
const cents = (n: number) => Math.round((n + Number.EPSILON) * 100);
const boundedText = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const refKey = (value: unknown) => boundedText(value, 160).normalize('NFKC').replace(/[^a-z0-9]/gi, '').toUpperCase();
const methodNames = ['Binance P2P (USDT)', 'Zelle', 'Dólares Efectivo', 'Transferencia USD'];
const isId = (value: string) => /^[a-zA-Z0-9-]{8,96}$/.test(value);
function validDate(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}
function validateSnapshot(snapshot: CurrencyConversionSnapshot) {
  if (!Array.isArray(snapshot.accounts) || !snapshot.accounts.length || !Array.isArray(snapshot.currencyPurchases)
    || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) {
    throw new CurrencyConversionError('Los saldos de esta empresa no están disponibles. No se registró la operación.', 503);
  }
}
function selectAccount(snapshot: CurrencyConversionSnapshot, id: string, currency: 'USD' | 'Bs') {
  const matches = snapshot.accounts.filter(a => a.id === id);
  if (matches.length !== 1 || matches[0].moneda !== currency || !Number.isFinite(matches[0].saldo)) throw new CurrencyConversionError('La cuenta seleccionada no está disponible en esta empresa.');
  return matches[0];
}
function moveAccount(accounts: AccountBalance[], id: string, delta: number) {
  return accounts.map(a => {
    if (a.id !== id) return a;
    const result = cents(a.saldo) + cents(delta);
    if (!Number.isSafeInteger(result) || result < 0) throw new CurrencyConversionError('El saldo disponible en ' + a.nombre + ' es insuficiente.', 409);
    return { ...a, saldo: result / 100 };
  });
}
export function activeCurrencyPurchases(purchases: CurrencyPurchase[]) {
  return purchases.filter(p => !p.anulada_at);
}
export function applyCurrencyConversion(snapshot: CurrencyConversionSnapshot, input: any, uid: string, now = new Date().toISOString()) {
  validateSnapshot(snapshot);
  const id = boundedText(input?.id, 96), fecha = boundedText(input?.fecha, 10), metodo = boundedText(input?.metodo, 50);
  const tipo = input?.tipo_operacion;
  if (!isId(id) || !validDate(fecha) || !methodNames.includes(metodo) || !['compra', 'venta'].includes(tipo))
    throw new CurrencyConversionError('Operacion, fecha o canal de divisa inválidos.');
  const bs = Number(tipo === 'compra' ? input.monto_bs_gastado : input.monto_bs_resultante);
  const usd = Number(tipo === 'compra' ? input.monto_usd_recibido : input.monto_usd_entregado);
  const tasa = Number(input.tasa_compra);
  if (![bs, usd, tasa].every(n => Number.isFinite(n) && n > 0 && n <= 1e12)
      || !Number.isSafeInteger(cents(bs)) || !Number.isSafeInteger(cents(usd))
      || cents(bs) <= 0 || cents(usd) <= 0 || Number(tasa.toFixed(4)) <= 0
      || Math.abs(cents(bs) / 100 / tasa - cents(usd) / 100) > 0.011)
    throw new CurrencyConversionError('Los importes de la operación no coinciden con la tasa de cambio.');
  const bsAmount = cents(bs) / 100, usdAmount = cents(usd) / 100;
  const originId = boundedText(input.cuenta_origen_id, 96), destinationId = boundedText(input.cuenta_destino_id, 96);
  const externalOrigin = boundedText(input.origen_externo, 120);
  if (!destinationId || (!originId && (!externalOrigin || tipo !== 'compra')) || (originId && externalOrigin))
    throw new CurrencyConversionError('Indica la cuenta real de origen y la cuenta de destino, o el banco externo por conciliar.');
  const dest = selectAccount(snapshot, destinationId, tipo === 'compra' ? 'USD' : 'Bs');
  const orig = originId ? selectAccount(snapshot, originId, tipo === 'compra' ? 'Bs' : 'USD') : null;
  const referencia = boundedText(input.referencia, 160);
  if (!refKey(referencia)) throw new CurrencyConversionError('Indica la referencia o identificador del comprobante para evitar duplicados.');
  const record: CurrencyPurchase = {
    id, fecha, metodo: metodo as CurrencyPurchase['metodo'], tipo_operacion: tipo,
    monto_bs_gastado: tipo === 'compra' ? bsAmount : 0, monto_usd_recibido: tipo === 'compra' ? usdAmount : 0,
    monto_bs_resultante: tipo === 'venta' ? bsAmount : undefined, monto_usd_entregado: tipo === 'venta' ? usdAmount : undefined,
    tasa_compra: Number(tasa.toFixed(4)), referencia, usuario: uid, created_at: now,
    cuenta_origen: orig?.nombre ?? externalOrigin, cuenta_destino: dest.nombre,
    cuenta_origen_id: orig?.id, cuenta_destino_id: dest.id,
    origen_externo: orig ? undefined : externalOrigin, origen_pendiente_conciliacion: !orig,
    notas: boundedText(input.notas, 1000), version_persistencia: 1,
  };
  const existing = snapshot.currencyPurchases.find(p => p.id === id || (
    refKey(p.referencia) === refKey(referencia)
    && (p.cuenta_origen_id && p.cuenta_origen_id === record.cuenta_origen_id ||
      !p.cuenta_origen || refKey(p.cuenta_origen) === refKey(record.cuenta_origen))));
  if (existing) {
    const same = !existing.anulada_at && existing.version_persistencia === 1 &&
      existing.fecha === record.fecha && existing.tipo_operacion === record.tipo_operacion &&
      existing.monto_bs_gastado === record.monto_bs_gastado && existing.monto_usd_recibido === record.monto_usd_recibido &&
      existing.monto_bs_resultante === record.monto_bs_resultante && existing.monto_usd_entregado === record.monto_usd_entregado &&
      existing.tasa_compra === record.tasa_compra && existing.metodo === record.metodo &&
      refKey(existing.referencia) === refKey(record.referencia) &&
      (existing.cuenta_origen_id || '') === (record.cuenta_origen_id || '') &&
      existing.cuenta_destino_id === record.cuenta_destino_id && (existing.origen_externo || '') === (record.origen_externo || '');
    if (!same) throw new CurrencyConversionError('La referencia o identificador ya existe con otros datos. Revísalo antes de continuar.', 409);
    return { snapshot, record: existing, duplicate: true };
  }
  let accounts = snapshot.accounts;
  if (orig) accounts = moveAccount(accounts, orig.id, -(tipo === 'compra' ? bsAmount : usdAmount));
  accounts = moveAccount(accounts, dest.id, tipo === 'compra' ? usdAmount : bsAmount);
  return { snapshot: { accounts, currencyPurchases: [record, ...snapshot.currencyPurchases], revision: snapshot.revision + 1 }, record, duplicate: false };
}
export function reverseCurrencyConversion(snapshot: CurrencyConversionSnapshot, id: string, uid: string, now = new Date().toISOString()) {
  validateSnapshot(snapshot);
  const record = snapshot.currencyPurchases.find(p => p.id === id);
  if (!record) throw new CurrencyConversionError('No se encontró la conversión.', 404);
  if (record.anulada_at) return { snapshot, record, duplicate: true };
  if (record.version_persistencia !== 1 || !record.cuenta_destino_id) throw new CurrencyConversionError('La conversión histórica no tiene cuentas de origen y destino verificadas. Requiere conciliación antes de anularla.', 409);
  const compra = record.tipo_operacion === 'compra';
  const dest = selectAccount(snapshot, record.cuenta_destino_id, compra ? 'USD' : 'Bs');
  const amountDest = compra ? record.monto_usd_recibido : Number(record.monto_bs_resultante);
  let accounts = moveAccount(snapshot.accounts, dest.id, -amountDest);
  if (record.cuenta_origen_id) {
    const orig = selectAccount(snapshot, record.cuenta_origen_id, compra ? 'Bs' : 'USD');
    accounts = moveAccount(accounts, orig.id, compra ? record.monto_bs_gastado : Number(record.monto_usd_entregado));
  }
  const reversed = { ...record, anulada_at: now, anulada_por: uid };
  return { snapshot: { accounts, currencyPurchases: snapshot.currencyPurchases.map(p => p.id === id ? reversed : p), revision: snapshot.revision + 1 }, record: reversed, duplicate: false };
}
export async function readCurrencyConversionSnapshot(sql: Sql) {
  const rows = await sql`SELECT updated_at::text AS version, state->'accounts' AS accounts,
    COALESCE(state->'currencyPurchases','[]'::jsonb) AS purchases,
    COALESCE(state->>'currencyRevision','0') AS revision
    FROM nexoss_workspace_state WHERE id='current' AND jsonb_typeof(state)='object'`;
  const row = rows[0];
  if (!row) throw new CurrencyConversionError('No hay estado financiero disponible para la empresa.', 503);
  const snapshot = { accounts: row.accounts, currencyPurchases: row.purchases, revision: Number(row.revision) };
  validateSnapshot(snapshot);
  return { version: row.version as string, snapshot };
}
export async function mutateCurrencyConversion(sql: Sql, mutate: (snapshot: CurrencyConversionSnapshot) => ReturnType<typeof applyCurrencyConversion>) {
  // Lectura y actualización proyectadas. No transportar o reescribir productos, facturas ni fotos.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { version, snapshot } = await readCurrencyConversionSnapshot(sql);
    const result = mutate(snapshot);
    if (result.duplicate) return result;
    const saved = await sql`UPDATE nexoss_workspace_state SET
      state = jsonb_set(jsonb_set(jsonb_set(state,'{accounts}',${JSON.stringify(result.snapshot.accounts)}::jsonb,true),
      '{currencyPurchases}',${JSON.stringify(result.snapshot.currencyPurchases)}::jsonb,true),
      '{currencyRevision}',to_jsonb(${result.snapshot.revision}::integer),true),
      updated_at = clock_timestamp()
      WHERE id='current' AND updated_at = ${version}::timestamptz
      RETURNING updated_at`;
    if (saved.length === 1) return result;
  }
  throw new CurrencyConversionError('Otro movimiento modificó los saldos. Actualiza la pantalla y vuelve a intentar.', 409);
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyCurrencyConversion, activeCurrencyPurchases, reverseCurrencyConversion, mutateCurrencyConversion, reconcileWorkspaceAccounts, type CurrencyConversionSnapshot } from './currencyConversions.ts';

const blank = (): CurrencyConversionSnapshot => ({
  accounts: [
    { id:'bank-BDV', nombre:'Pago Móvil (BDV)', moneda:'Bs', saldo:35000 },
    { id:'bank-BNC', nombre:'Banco BNC', moneda:'Bs', saldo:42000 },
    { id:'cash-usd', nombre:'Efectivo USD', moneda:'USD', saldo:35 },
    { id:'zelle-usd', nombre:'Zelle', moneda:'USD', saldo:100 },
  ], currencyPurchases: [], revision: 0
});
const purchase = { id:'synthetic-operation-1', fecha:'2026-12-28', metodo:'Dólares Efectivo', tipo_operacion:'compra', monto_bs_gastado:11000, monto_usd_recibido:10, tasa_compra:1100, cuenta_origen_id:'bank-BNC', cuenta_destino_id:'cash-usd', referencia:'TEST-0001' };
const external = { ...purchase, id:'synthetic-operation-2', referencia:'TEST-0002', cuenta_origen_id:undefined, origen_externo:'Banesco' };
const balances = (s:CurrencyConversionSnapshot) => Object.fromEntries(s.accounts.map(a=>[a.id,a.saldo]));

test('compra: solo cuenta Bs y caja USD seleccionadas se mueven, no gasto', () => {
  const s = blank(); const result = applyCurrencyConversion(s,purchase,'owner');
  assert.deepEqual(balances(result.snapshot),{ 'bank-BDV':35000,'bank-BNC':31000,'cash-usd':45,'zelle-usd':100 });
  assert.deepEqual(balances(s),{ 'bank-BDV':35000,'bank-BNC':42000,'cash-usd':35,'zelle-usd':100 });
  assert.equal(result.snapshot.revision,1); assert.equal(result.record.usuario,'owner');
  assert.equal(result.record.cuenta_origen,'Banco BNC'); assert.equal(result.record.cuenta_destino,'Efectivo USD');
});
test('origen externo no debita una cuenta distinta; acredita caja y deja pendiente la conciliación', () => {
  const result = applyCurrencyConversion(blank(),external,'owner');
  assert.deepEqual(balances(result.snapshot),{ 'bank-BDV':35000,'bank-BNC':42000,'cash-usd':45,'zelle-usd':100 });
  assert.equal(result.record.cuenta_origen,'Banesco'); assert.equal(result.record.origen_pendiente_conciliacion,true);
});
test('duplicado id o referencia normalizada: un solo movimiento; conflicto se bloquea', () => {
  const initial=applyCurrencyConversion(blank(),purchase,'owner').snapshot;
  const same=applyCurrencyConversion(initial,{...purchase,id:'retry-operation-3',referencia:'test 0001'},'owner');
  assert.equal(same.duplicate,true);assert.deepEqual(same.snapshot,initial);
  assert.throws(()=>applyCurrencyConversion(initial,{...purchase,monto_bs_gastado:22000,monto_usd_recibido:20},'owner'),/ya existe/);
});
test('monto/tasa inválidos, saldo insuficiente, cuenta foránea o incompleta no modifican datos', () => {
  const initial=blank();
  for(const bad of [
    {...purchase,tasa_compra:900},
    {...purchase,monto_bs_gastado:Infinity},
    {...purchase,fecha:'2026-02-30'},
    {...purchase,cuenta_origen_id:'foreign-id'},
    {...purchase,cuenta_destino_id:'bank-BNC'},
    {...purchase,cuenta_origen_id:undefined},
    {...purchase,referencia:''},
    {...purchase,monto_bs_gastado:50000,monto_usd_recibido:50,tasa_compra:1000},
  ]) assert.throws(()=>applyCurrencyConversion(initial,bad,'owner'));
  assert.deepEqual(initial,blank());
});
test('venta y reversión son de cuentas precisas; reversión conserva historial, idempotente', () => {
  const s=applyCurrencyConversion(blank(),{...purchase, tipo_operacion:'venta', cuenta_origen_id:'cash-usd', cuenta_destino_id:'bank-BNC', monto_usd_entregado:10,monto_bs_resultante:11000},'owner').snapshot;
  assert.equal(balances(s)['cash-usd'],25);assert.equal(balances(s)['bank-BNC'],53000);
  const reversed=reverseCurrencyConversion(s,purchase.id,'owner').snapshot;
  assert.deepEqual(balances(reversed),balances(blank()));assert.equal(activeCurrencyPurchases(reversed.currencyPurchases).length,0);
  assert.equal(reversed.currencyPurchases.length,1);assert.ok(reversed.currencyPurchases[0].anulada_at);
  assert.equal(reverseCurrencyConversion(reversed,purchase.id,'owner').duplicate,true);
  assert.throws(()=>applyCurrencyConversion(reversed,purchase,'owner'),/ya existe/);
});
test('registro legado con cuenta desconocida conserva historial, no se revierte a ciegas',()=>{
  const s=blank();s.currencyPurchases=[{...purchase,id:'old-fx',usuario:'legacy',created_at:'2026-12-01',version_persistencia:undefined} as any];
  assert.throws(()=>reverseCurrencyConversion(s,'old-fx','owner'),/histórica/);
});
test('reversión de compra externa no acredita bolívares ficticios', () => {
 const s=applyCurrencyConversion(blank(),external,'owner').snapshot;
 const reversed=reverseCurrencyConversion(s,external.id,'owner').snapshot;
 assert.deepEqual(balances(reversed),balances(blank()));
});
function mockSql(snapshot:CurrencyConversionSnapshot, simulateRace=false) {
 let db=structuredClone(snapshot), version=1, race=simulateRace;
 const other={sales:[{id:'sale-A',total:52}],expenses:[{id:'expense-A',usd:5}],products:[{id:'shoe-A',stock:4}]};
 const sql=async (strings:TemplateStringsArray,...p:any[])=>{
  const query=strings.join('?');
  if(query.includes('SELECT updated_at')) return [{version:String(version),accounts:structuredClone(db.accounts),purchases:structuredClone(db.currencyPurchases),revision:String(db.revision)}];
  if(query.includes('UPDATE nexoss_workspace_state')) {
    if(race){race=false;version++;db.accounts[1].saldo+=1000;return [];}
    if(p[3]!==String(version))return [];
    db={accounts:JSON.parse(p[0]),currencyPurchases:JSON.parse(p[1]),revision:p[2]};version++;
    return [{updated_at:String(version)}];
  }
  throw Error(query);
 };
 return {sql,state:()=>structuredClone(db),other};
}
test('write CAS: reintento por carrera, guarda una vez; aislamiento A/B',async()=>{
  const A=mockSql(blank(),true), B=mockSql(blank());
  const result=await mutateCurrencyConversion(A.sql,s=>applyCurrencyConversion(s,purchase,'ownerA'));
  assert.equal(result.snapshot.revision,1);assert.equal(balances(A.state())['bank-BNC'],32000);
  assert.equal(balances(B.state())['bank-BNC'],42000);
  assert.deepEqual(A.other,{sales:[{id:'sale-A',total:52}],expenses:[{id:'expense-A',usd:5}],products:[{id:'shoe-A',stock:4}]});
  const retry=await mutateCurrencyConversion(A.sql,s=>applyCurrencyConversion(s,purchase,'ownerA'));
  assert.equal(retry.duplicate,true);assert.equal(A.state().currencyPurchases.length,1);
});


test('venta concurrente con divisas: conserva ambas operaciones y no acredita dos veces',()=>{
 const original=blank().accounts;
 const live=applyCurrencyConversion(blank(),external,'owner').snapshot.accounts;
 const sale=original.map(a=>a.id==='cash-usd'?{...a,saldo:a.saldo+20}:a);
 const result=reconcileWorkspaceAccounts(live,sale,original,1,0,false,{saleId:'test-sale'});
 assert.equal(result.find(a=>a.id==='cash-usd')!.saldo,65);
 assert.deepEqual(reconcileWorkspaceAccounts(result,sale,original,1,0,true,{saleId:'test-sale'}),result);
 assert.deepEqual(reconcileWorkspaceAccounts(result,original,original,1,0,false,{}),result);
 assert.throws(()=>reconcileWorkspaceAccounts(result,sale,original,1,0,false,{replaceAccounts:true}),/cuentas cambiaron/);
});
test('una venta ya incluida en la revisión de divisas no sobrescribe el saldo actualizado',()=>{
 const original=blank().accounts;
 const sale=original.map(a=>a.id==='cash-usd'?{...a,saldo:a.saldo+20}:a);
 const live=applyCurrencyConversion({...blank(),accounts:sale},external,'owner').snapshot.accounts;
 assert.equal(live.find(a=>a.id==='cash-usd')!.saldo,65);
 assert.deepEqual(reconcileWorkspaceAccounts(live,sale,original,1,0,true,{saleId:'test-sale'}),live);
});

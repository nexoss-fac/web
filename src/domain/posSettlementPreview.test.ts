import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Sale, BankMovement } from '../types.ts';
import { MAKD_CREDIT_COMPANY_ID as companyId } from './makdCreditCompany.ts';
import { emptyPosClose, previewPosClose, canPreviewPosClose } from './posSettlementPreview.ts';

const close = {...emptyPosClose(companyId),terminal:'T01',merchant:'M01',lot:'L001',bank:'Banco A',account:'1234',from:'2026-12-27',closeDate:'2026-12-27',depositThrough:'2026-12-29',gross:'1000,00',fee:'20,00',withholding:'10,00',vouchers:'000123;600,00\n000124;400,00',bankReferences:'LQ-01'};
const sale = (id: string, ref: string, monto:number, overrides:Partial<Sale>={}): Sale => ({
  id,numero_factura:'SIM-'+id,fecha:'2026-12-28T02:00:00Z',estado:'completada',
  pagos:[{id:'p-'+id,cuenta:'Punto de Venta',moneda:'Bs',referencia_pos:ref,monto,tasa:1000,monto_equivalente_usd:monto/1000}],...overrides,
} as Sale);
const movement = (overrides:Partial<BankMovement>={}): BankMovement => ({
  id:'m',fecha:'2026-12-28',banco:'Banco A',tipo:'credito_ingreso',referencia:'LQ-01',monto_bs:970,estado_conciliacion:'pendiente',...overrides,
} as BankMovement);
const source = {companyId,role:'admin',industry:'footwear',sales:[sale('1','000123',600),sale('2','000124',400)],movements:[movement()]};

test('dos vouchers, un depósito neto, fecha Caracas y descuentos explícitos',()=>{
  const r=previewPosClose(close,source);
  assert.equal(r.status,'cuadra');assert.equal(r.expected,97000);assert.equal(r.deposited,97000);assert.equal(r.difference,0);
  assert.deepEqual(r.vouchers.map(v=>v.invoice),['SIM-1','SIM-2']);
});
test('dos acreditaciones vinculadas por referencias diferentes',()=>{
  const r=previewPosClose({...close,bankReferences:'LQ-01\nLQ-02'},{...source,movements:[movement({monto_bs:500}),movement({id:'m2',referencia:'LQ-02',monto_bs:470})]});
  assert.equal(r.status,'cuadra');assert.equal(r.deposited,97000);
});
test('sin depósito y depósitos parciales',()=>{
  assert.equal(previewPosClose(close,{...source,movements:[]}).status,'sin-deposito');
  const r=previewPosClose(close,{...source,movements:[movement({monto_bs:500})]});
  assert.equal(r.status,'parcial');assert.equal(r.difference,-47000);
});
test('exceso de abono es diferencia, nunca ingreso extra',()=>{
  const r=previewPosClose(close,{...source,movements:[movement({monto_bs:1000})]});
  assert.equal(r.status,'diferencia');assert.equal(r.difference,3000);
});
test('no cruza otra empresa ni cajero u otra industria',()=>{
  assert.equal(canPreviewPosClose(companyId,'owner','footwear'),true);
  for (const overrides of [{companyId:'otra'},{role:'cashier'},{industry:'health'}]) {
    const r=previewPosClose(close,{...source,...overrides});assert.equal(r.status,'revisar');assert.equal(r.deposited,0);assert.equal(r.vouchers.length,0);
  }
  assert.equal(previewPosClose({...close,companyId:'otra'},source).vouchers.length,0);
});
test('cierre con vouchers repetidos o bruto incorrecto bloquea',()=>{
  for (const d of [{...close,vouchers:'000123;600\n000123;600'},{...close,gross:'999'}]) assert.equal(previewPosClose(d,source).status,'revisar');
});
test('vouchers ambiguos, anulados, USD, fechas fuera o referencia bancaria en lugar del voucher',()=>{
  const second=source.sales[1];
  const variations=[
    [...source.sales,sale('3','000123',600)],
    [sale('1','000123',600,{estado:'anulada'}),second],
    [sale('1','000123',600,{fecha:'2026-12-28T05:00:00Z'}),second],
    [{...source.sales[0],pagos:[{...source.sales[0].pagos[0],moneda:'USD' as const}]},second],
    [{...source.sales[0],pagos:[{...source.sales[0].pagos[0],referencia_pos:undefined,referencia:'000123'}]},second],
  ];
  for (const sales of variations) assert.equal(previewPosClose(close,{...source,sales}).status,'revisar');
});
test('no cruza débito, crédito conciliado, Cashea, movimientos ligados o referencias ambiguas',()=>{
  for(const movements of [[movement({tipo:'debito_egreso'})],[movement({estado_conciliacion:'conciliado'})],[movement({notas:'CASHEA_EXCEL_ROW:123'})],[movement({vinculado_id:'venta'})],[movement(),movement({id:'m2'})]]) {
    const r=previewPosClose(close,{...source,movements});assert.equal(r.status,'revisar');assert.equal(r.deposited,0);
  }
});
test('referencia bancaria duplicada no duplica importe',()=>{
  const r=previewPosClose({...close,bankReferences:'LQ-01\nLQ-01'},source);
  assert.equal(r.status,'revisar');assert.equal(r.deposited,97000);
});
test('filtros banco y fecha, sin buscar de forma heurística',()=>{
  for(const m of [movement({banco:'Banco B'}),movement({fecha:'2026-12-26'}),movement({fecha:'2026-12-30'}),movement({referencia:'LQ-02'})]) {
    assert.equal(previewPosClose(close,{...source,movements:[m]}).status,'sin-deposito');
  }
});
test('montos explícitos, no hay inferencias de comisiones o tasas',()=>{
  for(const d of [{...close,fee:''},{...close,fee:'-1'},{...close,withholding:'1001'},{...close,gross:'1.000,00'},{...close,gross:'1000.001'}]) assert.equal(previewPosClose(d,source).status,'revisar');
});
test('preserva zeros y separadores, no altera entradas ni datos reales',()=>{
  const before=JSON.stringify([source,close]);previewPosClose(close,source);assert.equal(JSON.stringify([source,close]),before);
  assert.equal(previewPosClose({...close,vouchers:'123;600\n000124;400'},source).status,'revisar');
});
test('una acreditación encontrada y una no encontrada no dan cierre completo',()=>{
  assert.equal(previewPosClose({...close,bankReferences:'LQ-01\nLQ-02'},source).status,'revisar');
});
test('invalidez de fecha, cierre sin monto neto y voucher de importe incorrecto',()=>{
  for (const d of [{...close,closeDate:'2026-02-30'},{...close,fee:'1000',withholding:'0'},{...close,vouchers:'000123;599\n000124;401'}]) assert.equal(previewPosClose(d,source).status,'revisar');
});

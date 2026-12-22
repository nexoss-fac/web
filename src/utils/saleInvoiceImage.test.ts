import assert from 'node:assert/strict';
import test from 'node:test';
import type { Sale } from '../types.ts';
import { saleInvoiceLines, wrapInvoiceText } from './saleInvoiceImage.ts';

function fakeSale(overrides: Partial<Sale> = {}): Sale {
  return {
    id:'private',numero_factura:'QA-105',cliente_nombre:'Cliente ficticio',cliente_rif:'J-QA',fecha:'2026-12-08T15:00:00Z',
    subtotal_usd:100,descuento_usd:0,total_usd:116,total_bs:1160,porcentaje_iva:16,tasa_cambio:10,
    iva_monto_usd:16,aplica_iva:true,created_at:'2026-12-08T15:00:00Z',costo_total_usd:42,ganancia_neta_usd:74,usuario:'private',
    items:[{producto_id:'private',nombre_producto:'Yogur natural',sku:'Y-1',talla:'150 g',marca:'Fitgurt',
      cantidad:2,precio_unitario:50,costo_unitario:21,subtotal:100}],pagos:[],...overrides,
  };
}
const brand={name:'Empresa de prueba',rif:'J-TEST',address:'Dirección de prueba'};

test('venta shares item, historical totals and actual IVA without hidden costs',()=>{
  const output=saleInvoiceLines(fakeSale(),brand).map(line=>line.text).join('\n');
  assert.match(output,/Yogur natural/);
  assert.match(output,/IVA 16%: US\$ 16,00/);
  assert.match(output,/Total: US\$ 116,00 · Bs 1[.\s]?160,00/);
  assert.match(output,/Dirección de prueba/);
  assert.doesNotMatch(output,/private|backend|costo|ganancia/i);
});
test('only relevant variant and an actual cancellation are clearly marked',()=>{
  const sale=fakeSale({estado:'anulada', iva_incluido:true});
  assert.ok(saleInvoiceLines(sale,{...brand,variantLabel:'Talla'}).some(x=>x.text.includes('Talla 150 g')));
  assert.ok(saleInvoiceLines(sale,brand).some(x=>x.text==='FACTURA ANULADA'));
  assert.ok(saleInvoiceLines(sale,brand).some(x=>x.text.startsWith('IVA 16% (incluido)')));
});
test('wrap is complete even for a long uninterrupted token',()=>{
  const wrapped=wrapInvoiceText('Uno DOSLARGUISIMO tres',candidate=>candidate.length<=6);
  assert.ok(wrapped.every(line=>line.length<=6));
  assert.equal(wrapped.join('').replaceAll(' ',''),'UnoDOSLARGUISIMOtres');
});

test('un comprobante identifica el plazo corto, sin alterar los créditos históricos', () => {
  assert.ok(saleInvoiceLines(fakeSale({condicion_pago:'credito',plazo_credito_dias:7}),brand).some(line=>line.text==='Condición: Crédito a 7 días desde la entrega'));
  assert.ok(saleInvoiceLines(fakeSale({condicion_pago:'credito'}),brand).some(line=>line.text==='Condición: crédito'));
});

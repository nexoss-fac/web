import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findLexxInvoices,parseLexxPayment,lexxCreditQuery} from './lexxPaymentDraft.ts';

const examples=[
  {sale_id:'a',invoice_number:'MK-000104',client_name:'Central Santo Tomé II, C.A.',balance:0.97,paid:69.03},
  {sale_id:'b',invoice_number:'MK-000103',client_name:'Central Santo Tomé III, C.A.',balance:11.2,paid:70},
];
test('exact invoice, partial client, and no fabricated selection',()=>{
  assert.deepEqual(findLexxInvoices('Busca la factura mk-000104',examples),[examples[0]]);
  assert.deepEqual(findLexxInvoices('¿Cuánto debe Santo Tomé?',examples),examples);
  assert.deepEqual(findLexxInvoices('Dime el saldo de Santo Tomé III',examples),[examples[1]]);
  assert.deepEqual(findLexxInvoices('registra pago de factura ZY-000104',examples),[]);
});
test('extracts labelled bolivars, reference and payment date, never balance or rate',()=>{
  assert.deepEqual(parseLexxPayment('Transferencia\nFecha del pago: 04/12/2026\nMonto recibido: Bs 65.483,86\nReferencia: 00156686\nSaldo USD 70'),{
    day:'2026-12-04',amount:'65483.86',ref:'00156686',method:'Transferencia',retention:false,ambiguous:false,
  });
  assert.equal(parseLexxPayment('Saldo: Bs 65.483,86').amount,undefined);
  assert.equal(parseLexxPayment('Fecha: 31/02/2026').day,undefined);
});
test('bank voucher with several lines or totals needs human input; retentions are not abonos',()=>{
  assert.deepEqual(parseLexxPayment('Monto: Bs 65.483,86\nFT/TR 00104\nDP/TR 00104-I'),{retention:false,ambiguous:true});
  assert.equal(parseLexxPayment('Monto: Bs 100,00\nMonto: Bs 90,00').ambiguous,true);
  assert.deepEqual(parseLexxPayment('Comprobante de retención\nMonto: Bs 100,00'),{retention:true,ambiguous:false});
});

test('reads an explicitly labelled invoice, not an arbitrary bank identifier',()=>{
  assert.equal(parseLexxPayment('Factura: MK-000104\nReferencia: 00156686').invoice,'MK-000104');
  assert.equal(parseLexxPayment('Factura: MK-000104\nFactura: MK-000105').ambiguous,true);
});

test('shared commercial and clinic search sends only the invoice or customer terms',()=>{
  assert.equal(lexxCreditQuery('Corrige el abono de la factura mk-000104'),'MK-000104');
  assert.equal(lexxCreditQuery('¿Cuánto debe Santo Tomé?'),'Santo Tomé');
  assert.equal(lexxCreditQuery('Busca la factura'),'');
});

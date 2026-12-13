import {test} from 'node:test';
import assert from 'node:assert/strict';
import {exactPaymentRate,looksLikeVatRetentionFile,normalizePaymentRate,parsePaymentReceiptDraft,paymentUsdCents} from './paymentReceiptDraft.ts';

test('calcula el abono por céntimos y no usa una tasa inventada',()=>{
  assert.equal(paymentUsdCents('2.100,00','42'),5000);
  assert.equal(paymentUsdCents('1,00','6,4'),16);
  assert.equal(paymentUsdCents('2300',''),null);
  assert.equal(normalizePaymentRate('42,12345'),null);
  assert.equal(exactPaymentRate('2026-12-02',{status:'synced',officialDate:'2026-12-03',rate:48},{'2026-12-01':40}),'');
  assert.equal(exactPaymentRate('2026-12-02',{status:'synced',officialDate:'2026-12-03',rate:48},{'2026-12-02':42.125}),'42.1250');
});

test('sugiere importe, fecha, referencia y método de una transferencia bancaria en Bs',()=>{
  assert.deepEqual(parsePaymentReceiptDraft('Comprobante de transferencia\nFecha del pago: 12/12/2026\nMonto transferido: Bs. 12.345,67\nReferencia del pago: 0090081234\nComisión: Bs 8,00\nSaldo pendiente: Bs 20,00'),{
    kind:'payment',draft:{day:'2026-12-12',amountBs:'12345.67',reference:'0090081234',method:'Transferencia'},
  });
});
test('reconoce campos en líneas contiguas sin usar el saldo, cuenta, comisión o tasa del documento',()=>{
  assert.deepEqual(parsePaymentReceiptDraft('Pago móvil\nFecha y hora\n2026-12-10 14:30\nMonto (VES)\n1,250.30\nReferencia\n00887766\nTasa 938,00'),{
    kind:'payment',draft:{day:'2026-12-10',amountBs:'1250.30',reference:'00887766',method:'Pago Móvil'},
  });
});
test('distingue retención, recibo no procesado y venta sin pago',()=>{
  assert.equal(looksLikeVatRetentionFile('0001_RET_IVA_EJEMPLO.pdf'),true);
  assert.equal(looksLikeVatRetentionFile('transferencia_2026.pdf'),false);
  assert.deepEqual(parsePaymentReceiptDraft('COMPROBANTE DE RETENCIÓN − LEY IVA\nInformación del impuesto retenido\nTotal compras Bs 7400'),{kind:'retention',draft:{}});
  assert.deepEqual(parsePaymentReceiptDraft('Comprobante de transferencia\nEstado: Rechazada\nMonto Bs 400,00'),{kind:'notCompleted',draft:{}});
  assert.deepEqual(parsePaymentReceiptDraft('Factura de venta\nTotal Bs 700,00'),{kind:'unknown',draft:{}});
});
test('evita valores contradictorios, fechas imposibles y monedas sin verificar',()=>{
  assert.deepEqual(parsePaymentReceiptDraft('Transferencia\nFecha: 31/02/2026\nMonto: Bs 150,00\nMonto: VES 90.00\nReferencia: 0001\nReferencia: 0002'),{
    kind:'payment',draft:{method:'Transferencia'},
  });
  assert.equal(parsePaymentReceiptDraft('Transferencia\nMonto: USD 50,00').draft.amountBs,undefined);
  assert.equal(parsePaymentReceiptDraft('Transferencia\nComisión: Bs 1,00\nMonto: 12,00').draft.amountBs,undefined);
});

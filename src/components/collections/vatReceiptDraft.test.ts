import {test} from 'node:test';
import assert from 'node:assert/strict';
import {layout} from './readVatReceipt.ts';
import {formatVatBs,parseVatReceiptDraft,vatAmountCents,vatDraftMatchesInvoice,vatInvoiceDifferenceBs} from './vatReceiptDraft.ts';

const row='1  25/11/2026  00104  00-000104  01-reg  74.912,17  0,00  64.579,46  16,00  10.332,71  10.332,71';
const doc=(rows=row)=>[
  'COMPROBANTE DE RETENCIÓN LEY IVA','NRO.COMPROBANTE: 20261100070214 FECHA EMISIÓN: 26/11/2026',
  'FECHA ENTREGA: 30/11/2026','AGENTE DE RETENCIÓN: (PERSONA JURÍDICA)','EMPRESA FICTICIA II  J−12345678−9',
  'SUJETO RETENIDO','PROVEEDOR DE PRUEBA  J111111111','INFORMACIÓN DEL IMPUESTO RETENIDO',
  'OPER. FECHA NÚMERO TOTAL COMPRAS IVA RETENIDO', rows,'74.912,17   0,00   64.579,46   10.332,71    10.332,71',
].join('\n');
test('lee una retención según la línea de factura, no el RIF del proveedor ni la fecha de entrega',()=>{
  assert.deepEqual(parseVatReceiptDraft(doc()),{multiple:false,draft:{
    invoice:'00104',rif:'J123456789',certificate:'20261100070214',issuedOn:'2026-11-26',
    invoiceTotalBs:'74912.17',amountBs:'10332.71',
  }});
});
test('no copia el total general ni elige una factura en comprobantes con varias',()=>{
  const result=parseVatReceiptDraft(doc(row+'\n'+row.replace('00104','00105').replace(/^1/,'2')));
  assert.equal(result.multiple,true);assert.equal(result.draft.invoice,undefined);assert.equal(result.draft.amountBs,undefined);
});
test('no completa datos inconsistentes o ambiguos y no acepta un detalle de pago',()=>{
  const mixed=doc().replace('FECHA EMISIÓN: 26/11/2026','FECHA EMISIÓN: 31/11/2026').replace('J−12345678−9','J−12345678−9 J−98765432−1');
  const result=parseVatReceiptDraft(mixed.replace(/10\.332,71  10\.332,71/,'10.332,71  10.332,72'));
  assert.equal(result.draft.issuedOn,undefined);assert.equal(result.draft.rif,undefined);assert.equal(result.draft.invoice,undefined);
  assert.deepEqual(parseVatReceiptDraft('DETALLE DE PAGO\nFACTURA 00104\n10.332,71'),{draft:{},multiple:false});
});
test('usa la factura elegida con número completo o numérico; bloquea otro RIF o factura',()=>{
  const target={id:'sale-test',invoice:'MK-000104',rif:'J-12345678-9',label:'Cliente prueba'};
  assert.equal(vatDraftMatchesInvoice({invoice:'00104',rif:'J123456789'},target),true);
  assert.equal(vatDraftMatchesInvoice({invoice:'MK-000104'},target),true);
  assert.equal(vatDraftMatchesInvoice({invoice:'MN-000104'},target),false);
  assert.equal(vatDraftMatchesInvoice({invoice:'00104',rif:'J123456788'},target),false);
});

test('la posición de texto se corrige también en PDFs con rotación de 90 grados',()=>{
  const text=layout([
    {str:'DE RETENCION',transform:[0,6,-6,0,30,300]},
    {str:'COMPROBANTE',transform:[0,6,-6,0,30,256]},
    {str:'NRO.COMPROBANTE: +- 20261100070214',transform:[0,6,-6,0,45,24]},
  ],[0,1,1,0,0,0]);
  assert.match(text,/^COMPROBANTE DE RETENCION\n/);
  assert.equal(parseVatReceiptDraft(text).draft.certificate,'20261100070214');
});

test('comprueba el total histórico por céntimos en formatos venezolano y decimal',()=>{
  assert.equal(vatAmountCents('74.912,17'),7491217);
  assert.equal(vatAmountCents('74,912.17'),7491217);
  assert.equal(vatAmountCents('74912,2'),7491220);
  assert.equal(vatAmountCents('1.234'),null);
  assert.equal(vatAmountCents('NaN'),null);
  assert.equal(vatInvoiceDifferenceBs('74912.17','74.912,17'),0);
  assert.equal(vatInvoiceDifferenceBs('74912.17','74.911,87'),-30);
  assert.equal(vatInvoiceDifferenceBs(null,'74.912,17'),null);
  assert.match(formatVatBs(7491217),/^Bs 74[.,]912,17$/);
});

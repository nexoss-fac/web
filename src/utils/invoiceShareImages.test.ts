import assert from 'node:assert/strict';
import test from 'node:test';
import {invoiceImageName, isShareableInvoiceFile, MAX_INVOICE_SHARE_BYTES, prepareInvoiceShareImages, supportsInvoiceFileShare} from './invoiceShareImages.ts';

test('safe filename for a numbered invoice page',()=> {
  assert.equal(invoiceImageName('../Sonría factura-105', 'png', 2), 'Sonria-factura-105-pagina-2.png');
  assert.equal(invoiceImageName('', 'jpg'), 'factura.jpg');
});
test('file sharing checks files, not only message capability',()=>{
  const file = new File(['x'],'factura.png',{type:'image/png'});
  assert.equal(supportsInvoiceFileShare([file],{ share:async()=>{},canShare: data=>data?.files?.[0]===file }),true);
  assert.equal(supportsInvoiceFileShare([],{ share:async()=>{},canShare:()=>true }),false);
  assert.equal(supportsInvoiceFileShare([file],{ share:async()=>{},canShare:()=>false }),false);
});
test('bounded allowed formats, refusing SVG and oversized invoices',()=>{
  assert.equal(isShareableInvoiceFile({type:'image/svg+xml',size:8}),false);
  assert.equal(isShareableInvoiceFile({type:'application/pdf',size:MAX_INVOICE_SHARE_BYTES+1}),false);
  assert.equal(isShareableInvoiceFile({type:'image/jpeg',size:8}),true);
});
test('purchase photo is kept byte-for-byte, with an image MIME',async()=>{
  const [photo] = await prepareInvoiceShareImages(new Blob(['solo prueba'],{type:'image/jpeg'}),'factura-compra');
  assert.equal(photo.type,'image/jpeg');
  assert.equal(await photo.text(),'solo prueba');
  assert.equal(photo.name,'factura-compra.jpg');
});

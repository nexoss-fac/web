import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryProofSelectionError, prepareDeliveryProof } from './prepareDeliveryProof.ts';
import { DELIVERY_PROOF_MAX_BYTES } from '../../domain/orderDeliveryProof.ts';

const sample = Uint8Array.of(255,216,255,217);
const optimizerResult = { dataUrl:'data:image/jpeg;base64,'+Buffer.from(sample).toString('base64'),
  width:2560,height:1920,originalSize:1000000,compressedSize:sample.length,reductionPercentage:99 };
const photo = new File([new Uint8Array(600*1024)],'received.png',{type:'image/png',lastModified:123});
test('photo optimization is high-quality and only replaces with smaller verified bytes and correct JPG metadata',async()=>{
  const ready=await prepareDeliveryProof(photo,async(file,opts)=>{
    assert.equal(file,photo);
    assert.deepEqual(opts,{maxDimension:2560,quality:0.94,maxSizeBytes:Infinity,mimeType:'image/jpeg'});
    return optimizerResult;
  });
  assert.equal(ready.type,'image/jpeg');
  assert.equal(ready.name,'received.jpg');
  assert.equal(ready.lastModified,123);
  assert.deepEqual(new Uint8Array(await ready.arrayBuffer()),sample);
});
test('unchanged, invalid, or failed optimization keeps a valid-sized original',async()=>{
  assert.equal(await prepareDeliveryProof(photo,async()=>({...optimizerResult,compressedSize:photo.size})),photo);
  assert.equal(await prepareDeliveryProof(photo,async()=>({...optimizerResult,compressedSize:3})),photo);
  assert.equal(await prepareDeliveryProof(photo,async()=>{throw new Error('Canvas failed');}),photo);
});
test('large photos must reduce below the cap; PDF bytes never go through the photo optimizer',async()=>{
  const large = new File([new Uint8Array(DELIVERY_PROOF_MAX_BYTES+1)],'received.jpg');
  assert.equal(deliveryProofSelectionError(large),'');
  await assert.rejects(prepareDeliveryProof(large,async()=>{throw new Error('Canvas failed');}),/no se pudo reducir/);
  assert.equal((await prepareDeliveryProof(large,async()=>optimizerResult)).size,sample.length);
  const pdf=new File([new Uint8Array(600*1024)],'signed.pdf',{type:'application/pdf'});
  assert.equal(await prepareDeliveryProof(pdf,async()=>assert.fail('never rasterize PDF')),pdf);
  await assert.rejects(prepareDeliveryProof(new File([large],'signed.pdf')),/El PDF supera 5 MB/);
  assert.match(deliveryProofSelectionError(new File([new Uint8Array(13*1024*1024)],'recepcion.jpg')),/supera 12 MB/);
});

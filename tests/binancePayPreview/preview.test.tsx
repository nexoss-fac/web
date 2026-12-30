import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import React from 'react';
import { SyntheticBinanceCheckout, previewScope, type PreviewVerification } from './fixture.ts';
import { BinancePayPreview, type PreviewBackend } from './Preview.tsx';
import { BinancePayReadonlyPreview } from '../../src/components/pos/BinancePayReadonlyPreview.tsx';
import type { BinancePayPreviewResult } from '../../src/domain/binancePayPreview.ts';

const pglite=process.env.PGLITE_ENTRY;
const domEntry=process.env.HAPPY_DOM_ENTRY;

test('synthetic backend: validates whole and partial mixed payments; rejects replay and forged amount, atomically emits', {skip:!pglite},async()=>{
  const {PGlite}=await import(pathToFileURL(pglite!).href);
  const backend=await SyntheticBinanceCheckout.create(new PGlite());
  const full={reference:'SIM-FULL-55',amountUsdt:'55.00'},partial={reference:'SIM-PARTIAL-22',amountUsdt:'22.00'};
  try{
    assert.ok((await backend.verify(previewScope,full)).ok);
    assert.equal((await backend.verify(previewScope,{...full,amountUsdt:'55.01'})).ok,false);
    assert.equal((await backend.verify({...previewScope,companyId:'other'},full)).ok,false);
    assert.deepEqual(await backend.snapshot(),{stock:3,sales:[],claims:[],lastNumber:0});
    // Re-verifies the requested input on issuance: no trusted browser proof.
    assert.equal((await backend.issue(previewScope,{draftId:randomUUID(),binance:[{...full,amountUsdt:'999.00'}]})).ok,false);
    assert.equal((await backend.issue(previewScope,{draftId:randomUUID(),binance:[partial]})).ok,false);
    assert.deepEqual(await backend.snapshot(),{stock:3,sales:[],claims:[],lastNumber:0});
    assert.equal((await backend.issue(previewScope,{draftId:randomUUID(),binance:[partial,partial],transfer:{details:{bank:'Banco sintético',currency:'USD',reference:'BANK-SIM-11'},amountUsd:'11.00'}})).ok,false);
    const a={draftId:randomUUID(),binance:[full]};
    const first=await backend.issue(previewScope,a);
    assert.ok(first.ok&&first.number==='MK-000001');
    assert.ok((await backend.issue(previewScope,a)).ok);
    assert.equal((await backend.issue(previewScope,{...a,binance:[partial]})).ok,false);
    assert.equal((await backend.verify(previewScope,full)).ok,false);
    assert.equal((await backend.issue(previewScope,{...a,draftId:randomUUID()})).ok,false);
    const b=await backend.snapshot();
    assert.equal(b.stock,2);assert.equal(b.claims.length,1);assert.equal(b.sales.length,1);assert.equal(b.lastNumber,1);
    assert.equal(b.sales[0].pagos[0].asset,'USDT');
    assert.equal(b.sales[0].pagos[0].amount,'55.00');
    assert.equal(b.sales[0].pagos[0].conversionFixture,'1.00');
    const second=await backend.issue(previewScope,{draftId:randomUUID(),binance:[partial],
      transfer:{details:{bank:'Banco sintético',currency:'USD',reference:'BANK-SIM-33'},amountUsd:'33.00'}});
    assert.ok(second.ok&&second.number==='MK-000002');
    const after=await backend.snapshot();
    assert.equal(after.claims.length,2);assert.equal(after.stock,1);assert.equal(after.lastNumber,2);
    assert.equal(after.sales[1].pagos[0].asset,'USDT');assert.equal(after.sales[1].pagos[0].amount,'22.00');
    assert.equal(after.sales[1].pagos[1].moneda,'USD');assert.equal(after.sales[1].pagos[1].monto,33);
    // A fresh third sale consumes the last item. A subsequent verified receipt
    // must stay unclaimed when the final stock write fails: no number or sale.
    const third=await backend.issue(previewScope,{draftId:randomUUID(),binance:[{reference:'SIM-SECOND-55',amountUsdt:'55.00'}]});
    assert.ok(third.ok&&third.number==='MK-000003');
    const empty=await backend.snapshot();assert.equal(empty.stock,0);assert.equal(empty.lastNumber,3);
    const unused={reference:'SIM-STOCK-FAIL-55',amountUsdt:'55.00'};
    assert.ok((await backend.verify(previewScope,unused)).ok);
    assert.equal((await backend.issue(previewScope,{draftId:randomUUID(),binance:[unused]})).ok,false);
    assert.deepEqual(await backend.snapshot(),empty);
    assert.ok((await backend.verify(previewScope,unused)).ok);
  }finally{await backend.close();}
});

test('DOM preview: real form interaction, partial/mixed transfer, draft reset, duplicate and stale company response', {skip:!pglite||!domEntry},async()=>{
  const [{PGlite},{Window}]=await Promise.all([import(pathToFileURL(pglite!).href),import(pathToFileURL(domEntry!).href)]);
  const backend=await SyntheticBinanceCheckout.create(new PGlite());
  const win=new Window({url:'http://localhost'});
  const globals:Record<string,unknown>={window:win,document:win.document,navigator:win.navigator,HTMLElement:win.HTMLElement,
    HTMLInputElement:win.HTMLInputElement,Event:win.Event,IS_REACT_ACT_ENVIRONMENT:true};
  const prev=new Map<string,PropertyDescriptor|undefined>();
  for(const [name,value] of Object.entries(globals)){prev.set(name,Object.getOwnPropertyDescriptor(globalThis,name));Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});}
  const {createRoot}=await import('react-dom/client');
  const {act}=React;
  const container=win.document.createElement('div');win.document.body.appendChild(container);
  const root=createRoot(container as unknown as HTMLElement);
  let delayed=false, release:((value:PreviewVerification)=>void)|undefined;
  const wrapper:PreviewBackend={
    verify:(scope,input)=>delayed?new Promise(resolve=>{release=resolve;}):backend.verify(scope,input),
    issue:(scope,input)=>backend.issue(scope,input),
  };
  const q=(selector:string)=>{const el=container.querySelector(selector);assert.ok(el,selector);return el as any;};
  const button=(title:string)=>{const el=[...container.querySelectorAll('button')].find((b:any)=>b.textContent===title);assert.ok(el,title);return el;};
  const click=async(title:string)=>{await act(async()=>{button(title).click();});};
  const fill=async(selector:string,value:string)=>{await act(async()=>{
    const el=q(selector);
    // Use native input setter so React's value tracker sees the real input transition.
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value')?.set?.call(el,value);
    el.dispatchEvent(new win.Event('input',{bubbles:true}));
  });};
  const enterReceipt=async(ref:string,amount:string)=>{
    await fill('input[aria-label="ID de transacción"]',ref);await fill('input[aria-label="Importe USDT"]',amount);
    assert.equal(button('Verificar pago simulado').disabled,false);
    await click('Verificar pago simulado');
  };
  try{
    await act(async()=>{root.render(<BinancePayPreview backend={wrapper}/>);});
    assert.match(container.textContent,/SIN VALIDEZ FISCAL/);
    await enterReceipt('SIM-FULL-55','55.00');
    assert.match(q('[aria-label="USDT verificados"]').textContent,/55.00 USDT/);
    assert.deepEqual(await backend.snapshot(),{stock:3,sales:[],claims:[],lastNumber:0});
    assert.equal(button('Emitir factura simulada').disabled,false);
    await click('Emitir factura simulada');
    assert.equal(q('[aria-label="Última factura de prueba"]').textContent,'MK-000001');
    assert.equal(q('[aria-label="USDT verificados"]').textContent,'');
    assert.match(q('[aria-label="Saldo USD"]').textContent,/55.00/);
    assert.equal(q('input[aria-label="ID de transacción"]').value,'');
    assert.equal(button('Emitir factura simulada').disabled,true);
    await enterReceipt('SIM-FULL-55','55.00');
    assert.match(q('[role="status"]').textContent,/ya fue utilizada/);
    await enterReceipt('SIM-PARTIAL-22','22.00');
    assert.match(q('[aria-label="Saldo USD"]').textContent,/33.00/);
    await act(async()=>{q('input[type="checkbox"]').click();});
    await fill('input[placeholder="Nombre del banco"]','Banco sintético');
    await fill('input[placeholder="Número de operación"]','SIM-BNK-33');
    await fill('input[aria-label="Importe de transferencia USD"]','33.00');
    assert.equal(button('Emitir factura simulada').disabled,false);
    const before=await backend.snapshot();assert.equal(before.stock,2);assert.equal(before.claims.length,1);assert.equal(before.lastNumber,1);
    await click('Emitir factura simulada');
    assert.equal(q('[aria-label="Última factura de prueba"]').textContent,'MK-000002');
    assert.equal(container.querySelector('input[placeholder="Número de operación"]'),null);
    assert.equal(q('[aria-label="USDT verificados"]').textContent,'');
    const after=await backend.snapshot();assert.equal(after.stock,1);assert.equal(after.claims.length,2);assert.equal(after.lastNumber,2);
    // Pending asynchronous verification cannot follow a draft to a different company or new invoice.
    delayed=true;
    await fill('input[aria-label="ID de transacción"]','SIM-SECOND-55');
    await fill('input[aria-label="Importe USDT"]','55.00');
    await act(async()=>{button('Verificar pago simulado').click();});
    assert.ok(release);
    await click('Cambiar empresa');
    assert.match(q('[role="alert"]').textContent,/no disponible/);
    await click('Volver a MAKD sintético');
    await act(async()=>{release!({ok:true,receipt:{reference:'SIM-SECOND-55',amountUsdt:'55.00',usdCents:5500}});});
    assert.equal(q('[aria-label="USDT verificados"]').textContent,'');
    assert.equal(button('Emitir factura simulada').disabled,true);
    assert.deepEqual(await backend.snapshot(),after);
    // Production-shaped read-only component is unmounted in real POS. Exercise
    // it directly with the server contract; never let an observation apply a payment.
    let resolveObservation:((value:BinancePayPreviewResult)=>void)|undefined;
    const observed:BinancePayPreviewResult={ok:true,status:'OBSERVED_ONLY',applyAllowed:false,transactionId:'OBSERVE-22',
      amountUsdt:'22.00',usdEquivalent:'21.41',usdPerUsdt:'0.973',valuationPolicyId:'fixture-policy',transactionTime:'2026-12-23T22:40:00.000Z'};
    const requestPreview=()=>new Promise<BinancePayPreviewResult>(resolve=>{resolveObservation=resolve;});
    await act(async()=>{root.render(<BinancePayReadonlyPreview scopeKey="makd:cashier:draft-a" enabled requestPreview={requestPreview}/>);});
    await fill('label:nth-of-type(1) input','OBSERVE-22');await fill('label:nth-of-type(2) input','22.00');
    await act(async()=>{button('Consultar pago').click();});
    await act(async()=>{root.render(<BinancePayReadonlyPreview scopeKey="makd:cashier:draft-b" enabled requestPreview={requestPreview}/>);});
    await act(async()=>{resolveObservation!(observed);});
    assert.equal(container.querySelector('[role="status"]'),null);
    await fill('label:nth-of-type(1) input','OBSERVE-22');await fill('label:nth-of-type(2) input','22.00');
    await act(async()=>{button('Consultar pago').click();});
    await act(async()=>{resolveObservation!(observed);});
    assert.match(q('[role="status"]').textContent,/21.41 USD/);
    assert.match(q('[role="status"]').textContent,/Aún no aplicado/);
    assert.equal([...container.querySelectorAll('button')].length,1);
    assert.deepEqual(await backend.snapshot(),after);
    await act(async()=>{root.render(<BinancePayReadonlyPreview scopeKey="makd:cashier:draft-b" enabled={false} requestPreview={requestPreview}/>);});
    assert.equal(container.textContent,'');
  }finally{
    await act(async()=>{root.unmount();});await backend.close();await win.happyDOM.close();
    for(const [name,d] of prev){if(d)Object.defineProperty(globalThis,name,d);else Reflect.deleteProperty(globalThis,name);}
  }
});

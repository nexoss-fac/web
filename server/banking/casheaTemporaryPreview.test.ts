import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTemporaryCasheaOrder, previewTemporaryCasheaOrder, readTemporaryBatchConfig, readTemporaryPreviewConfig } from './casheaTemporaryPreview.ts';
import type { CasheaQuery } from './casheaQuotaLink.ts';
const raw = { until: '2026-12-12T22:00:00Z', order:'000001', source:'A-01', target:'B-01', invoiceTotal:35, instalment:7,
  quota:['1','2','3'].map(n=>({ reference:'Q'+n,date:'2026-11-2'+n,amountBs:'7000.00' })) };
const now=Date.parse('2026-12-12T21:00:00Z');
const config=readTemporaryPreviewConfig(JSON.stringify(raw),now)!;
function fixture() {
  const sale={id:'s', numero_factura:'B-01', fecha:new Date('2026-11-17T18:00:00Z'), estado:'completada',total_usd:35,
    pagos:[{id:'p',cuenta:'Cashea',monto_equivalente_usd:21}], total_cashea_pendiente_usd:21,cashea_abonos:[]};
  const bank=raw.quota.map((q,i)=>({id:'m'+i,fecha:q.date,referencia:q.reference,banco:'BNC',tipo:'credito_ingreso',monto_bs:q.amountBs,
    estado_conciliacion:'pendiente',notas:'CASHEA_EXCEL_ROW:'+JSON.stringify({ factura:raw.source, orden:raw.order, cuota:String(i+1),
    fechaTransaccion:q.date,montoVES:7000,montoAsignado:7,tasaCambio:1000 })}));
  const query:CasheaQuery=async(sql,params=[])=>{
    assert.match(sql,/^SELECT /);
    if(sql.startsWith('SELECT referencia, notas'))return {rows:bank.filter(b=>b.id===params[0])};
    if(sql.startsWith('SELECT id, numero_factura,'))return {rows:[sale]};
    if(sql.startsWith('SELECT id, fecha,'))return {rows:bank.filter(b=>b.referencia===params[0])};
    if(sql.startsWith('SELECT 1 FROM'))return {rows:[]};
    assert.fail(sql);
  };
  return { bank, sale, query };
}
test('requires ordered, unique evidence and a short activation window',()=>{
  assert.ok(config);
  assert.equal(readTemporaryPreviewConfig(JSON.stringify(raw), Date.parse(raw.until)),null);
  assert.equal(readTemporaryPreviewConfig(JSON.stringify({...raw,quota:[raw.quota[0],raw.quota[0],raw.quota[2]]}),now),null);
});
test('only selects and returns balances for the configured order without mutating records',async()=>{
  const f=fixture();
  assert.equal(await previewTemporaryCasheaOrder(f.query,'different',config,'operator','2026-12-12',true),null);
  assert.deepEqual(await previewTemporaryCasheaOrder(f.query,'m0',config,'operator','2026-12-12',false),
    {available:true,readOnly:true,order:'000001',source:'A-01',target:'B-01',balances:[21,14,7,0]});
  assert.equal(f.sale.total_cashea_pendiente_usd,21);
  assert.equal(f.sale.cashea_abonos.length,0);
  assert.ok(f.bank.every(b=>b.estado_conciliacion==='pendiente'));
});
test('rejects changed amounts and sale states before confirming anything',async()=>{
  const f=fixture();
  f.bank[2].monto_bs='6999.99';
  await assert.rejects(previewTemporaryCasheaOrder(f.query,'m0',config,'operator','2026-12-12',false),/no coincide/);
  f.sale.estado='anulada';
  await assert.rejects(previewTemporaryCasheaOrder(f.query,'m0',config,'operator','2026-12-12',false),/factura vigente/);
});


test('applies only the three rows under a lock, and no earlier update survives a simulated final write failure',async()=>{
  const f=fixture();
  let persisted=structuredClone({sale:f.sale,bank:f.bank});
  const run=async(fail:boolean)=>{
    const draft=structuredClone(persisted);
    let locked=false;
    const query:CasheaQuery=async(sql,p=[])=>{
      if (sql.startsWith('LOCK TABLE')) { locked=true; return {rows:[]}; }
      if (sql.startsWith('SELECT referencia, notas')) return {rows:draft.bank.filter(b=>b.id===p[0]&&b.estado_conciliacion==='pendiente')};
      if (sql.startsWith('SELECT id, numero_factura,')) return {rows:p[0]==='B01'?[draft.sale]:[]};
      if (sql.startsWith('SELECT id, fecha,')) return {rows:draft.bank.filter(b=>b.id===p[0]||b.referencia===p[0])};
      if (sql.startsWith('SELECT id FROM bank_reconciliations')) return {rows:draft.bank.filter(b=>b.id!==p[0]&&b.referencia===(p[1]??p[0]))};
      if (sql.startsWith('SELECT 1 FROM') || sql.startsWith('SELECT s.id FROM')) return {rows:[]};
      if (sql.startsWith('UPDATE sales_transactions')) {
        assert.ok(locked);
        Object.assign(draft.sale,{pagos:JSON.parse(p[1]),cashea_abonos:JSON.parse(p[2]),total_cashea_pendiente_usd:p[3],estado_cashea:p[4]});
        return {rows:[{id:p[0]}]};
      }
      if (sql.startsWith('UPDATE bank_reconciliations')) {
        assert.ok(locked);
        const item=draft.bank.find(b=>b.id===p[0]&&b.estado_conciliacion==='pendiente');
        if (!item || (fail&&item.id==='m2')) return {rows:[]};
        Object.assign(item,{estado_conciliacion:'conciliado',vinculado_tipo:p[1],vinculado_id:p[2]});
        return {rows:[{id:p[0]}]};
      }
      assert.fail(sql);
    };
    const result=await applyTemporaryCasheaOrder(query,'m0',config,'operator','2026-12-12');
    persisted=draft;
    return result;
  };
  await assert.rejects(run(true),/No se aplicó nada/);
  assert.deepEqual(persisted,{sale:f.sale,bank:f.bank});
  const result=await run(false);
  assert.deepEqual(result,{applied:true,order:'000001',target:'B-01',balances:[21,14,7,0],quotaCount:3});
  assert.equal(persisted.sale.total_cashea_pendiente_usd,0);
  assert.ok(persisted.bank.every(b=>b.estado_conciliacion==='conciliado'));
  assert.deepEqual(persisted.bank.map(b=>b.notas), f.bank.map(b=>b.notas));
  await assert.rejects(run(false),/vista previa válida/);
});

const syntheticBatch = () => ({
  companyId: '11111111-1111-4111-8111-111111111111', until:raw.until, expectedTotalUsd:74.32,
  orders:[[8,8],[15],[13.32],[6,6],[18]].map((values,i)=>({
    order:'90000'+i, source:'OLD-'+i,target:'NEW-'+i, saleDate:'2026-11-17',
    invoiceTotal:40, opening:i===4?18:30,
    quota:values.map((assignedUsd,j)=>({reference:'BANK'+i+j,date:'2026-11-2'+j,
      amountBs:10000+i+j, assignedUsd,quota:i===2?'1,2':i===4?'1,2,3':String(j+1)}))
  }))
});

test('accepts only the bounded temporary batch and rejects duplicates, overlapping installments, and changed amounts',()=>{
  const good=syntheticBatch();
  const read=(b:unknown)=>readTemporaryBatchConfig(JSON.stringify(b),now);
  assert.equal(read(good).length,5);
  assert.deepEqual(read(good).flatMap(c=>c.quota.map(q=>q.assigned)),[800,800,1500,1332,600,600,1800]);
  assert.deepEqual(read({...good,until:new Date(now).toISOString()}),[]);
  assert.deepEqual(read({...good,orders:good.orders.slice(1)}),[]);
  const duplicate = syntheticBatch();
  duplicate.orders[0].quota[0].reference=duplicate.orders[1].quota[0].reference;
  assert.deepEqual(read(duplicate),[]);
  const overlap = syntheticBatch();
  overlap.orders[0].quota[0].quota='1,2';
  assert.deepEqual(read(overlap),[]);
  const changed = syntheticBatch();
  changed.orders[1].quota[0].assignedUsd=5;
  assert.deepEqual(read(changed),[]);
  const reused = syntheticBatch();
  reused.orders[1].source=reused.orders[0].target;
  assert.deepEqual(read(reused),[]);
});

test('a grouped deposit reduces only its actual amount and leaves a partial balance; blocks a competing invoice or changed evidence',async()=>{
  const cfg=readTemporaryBatchConfig(JSON.stringify(syntheticBatch()),now)[2];
  const q=cfg.quota[0];
  const sale={id:'target',numero_factura:cfg.target,fecha:'2026-11-17T18:00:00Z',estado:'completada',
    total_usd:40,pagos:[{id:'p',cuenta:'Cashea',monto_equivalente_usd:30}],total_cashea_pendiente_usd:30,cashea_abonos:[]};
  const mov={id:'move',fecha:q.date,referencia:q.reference,banco:'BNC',tipo:'credito_ingreso',monto_bs:q.amountBs/100,
    estado_conciliacion:'pendiente',notas:'CASHEA_EXCEL_ROW:'+JSON.stringify({factura:cfg.source,orden:cfg.order,cuota:'1, 2',
      fechaTransaccion:q.date,montoVES:q.amountBs/100,montoAsignado:13.32,tasaCambio:1000})};
  let competing=false;
  const ledger:Array<string>=[];
  const query:CasheaQuery=async(sql,p=[])=>{
    if (sql.startsWith('LOCK TABLE')) return {rows:[]};
    if (sql.startsWith('SELECT referencia, notas')) return {rows:p[0]===mov.id&&mov.estado_conciliacion==='pendiente'?[mov]:[]};
    if (sql.startsWith('SELECT id, numero_factura,')) return {rows:[sale]};
    if (sql.startsWith('SELECT id, fecha,')) return {rows:[mov]};
    if (sql.includes("estado IS DISTINCT FROM 'anulada'")) return {rows:competing?[{id:'other'}]:[]};
    if (sql.startsWith('SELECT id FROM bank_reconciliations')) return {rows:p.length===1?[mov]:[]};
    if (sql.startsWith('SELECT 1 FROM') || sql.startsWith('SELECT s.id FROM')) return {rows:[]};
    if (sql.startsWith('UPDATE sales_transactions')) {
      Object.assign(sale,{pagos:JSON.parse(p[1]),cashea_abonos:JSON.parse(p[2]),total_cashea_pendiente_usd:p[3],estado_cashea:p[4]});
      ledger.push(sql.split(' ')[1]);return {rows:[sale]};
    }
    if (sql.startsWith('UPDATE bank_reconciliations')) {
      mov.estado_conciliacion='conciliado';
      ledger.push(sql.split(' ')[1]);return {rows:[mov]};
    }
    assert.fail(sql);
  };
  const args=[query,mov.id,cfg,'reviewer','2026-12-12'] as const;
  assert.deepEqual((await previewTemporaryCasheaOrder(...args,false) as {balances:number[]}).balances,[30,16.68]);
  assert.deepEqual(ledger,[]);
  competing=true;
  await assert.rejects(applyTemporaryCasheaOrder(...args),/competidora/);
  competing=false;
  mov.monto_bs+=1;
  await assert.rejects(applyTemporaryCasheaOrder(...args),/monto/);
  assert.deepEqual(ledger,[]);
  mov.monto_bs-=1;
  assert.deepEqual((await applyTemporaryCasheaOrder(...args)).balances,[30,16.68]);
  assert.equal(sale.total_cashea_pendiente_usd,16.68);
  assert.equal(Object.getOwnPropertyDescriptor(sale,'estado_cashea')?.value,'conciliado_parcial');
  assert.deepEqual(ledger,['sales_transactions','bank_reconciliations']);
  await assert.rejects(applyTemporaryCasheaOrder(...args),/vista previa válida/);
  assert.equal(ledger.length,2);
});

test('historical pair validates dates and client, and rejects any extra competing sale',async()=>{
  const basis=syntheticBatch();
  const spec={...basis,kind:'historical-pair',expectedTotalUsd:23,
    orders:[basis.orders[0],basis.orders[1]].map((r,i)=>({...r,earlierDay:i===0?'2026-11-16':null,
      buyerHash:'2bd806c97f0e00af1a1fc3328fa763a9269723c8db8fac4f93af71db186d6e90',quota:r.quota.slice(0,1)}))};
  const pair=readTemporaryBatchConfig(JSON.stringify(spec),now);
  assert.equal(pair.length,2);
  assert.deepEqual(readTemporaryBatchConfig(JSON.stringify({...spec,orders:[{...spec.orders[0],earlierDay:'2026-11-17'},spec.orders[1]]}),now),[]);
  const c=pair[0], q=c.quota[0];
  const old=[{fecha:'2026-11-17',estado:'anulada',total_usd:40},{fecha:'2026-11-16',estado:'completada',total_usd:40}];
  const sale={id:'s',numero_factura:c.target,fecha:'2026-11-17',estado:'completada',total_usd:40,cliente_nombre:'Alice',
    pagos:[{id:'p',cuenta:'Cashea',monto_equivalente_usd:30}],total_cashea_pendiente_usd:30,cashea_abonos:[]};
  const mov={id:'m',fecha:q.date,referencia:q.reference,banco:'BNC',tipo:'credito_ingreso',monto_bs:q.amountBs/100,estado_conciliacion:'pendiente',
    notas:'CASHEA_EXCEL_ROW:'+JSON.stringify({factura:c.source,orden:c.order,cuota:'1',fechaTransaccion:q.date,
      montoVES:q.amountBs/100,montoAsignado:q.assigned/100,tasaCambio:1000})};
  const query:CasheaQuery=async(s)=> {
    if(s.startsWith('SELECT fecha, estado')) return {rows:old};
    if(s.startsWith('SELECT id, numero_factura')) return {rows:[sale]};
    if(s.startsWith('SELECT referencia, notas') || s.startsWith('SELECT id, fecha'))return {rows:[mov]};
    if(s.startsWith('SELECT 1 FROM'))return {rows:[]};
    assert.fail(s);
  };
  const preview=()=>previewTemporaryCasheaOrder(query,'m',c,'operator','2026-12-12',false);
  assert.deepEqual((await preview() as {balances:number[]}).balances,[30,22]);
  old.push({fecha:'2026-11-17',estado:'completada',total_usd:40});
  await assert.rejects(preview(),/historial/);
  old.pop();
  sale.cliente_nombre='Otro';
  await assert.rejects(preview(),/cliente/);
});

test('replaces only three wrong links and applies only two confirmed deposits, atomically',async()=>{
  const cfg=readTemporaryBatchConfig(JSON.stringify({kind:'replace-mismatch',companyId:syntheticBatch().companyId,
    until:raw.until,expectedTotalUsd:20,orders:[{order:'900100',source:'LEGACY',target:'VALID',saleDate:'2026-11-17',
      invoiceTotal:50,opening:30,quota:[1,2].map(i=>({reference:'NEW'+i,quota:String(i),date:'2026-11-2'+i,amountBs:10000,assignedUsd:10})),
      restore:{order:'900101',before:3,buyerHash:'2bd806c97f0e00af1a1fc3328fa763a9269723c8db8fac4f93af71db186d6e90',
        quota:[1,2,3].map(i=>({reference:'OLD'+i,quota:String(i),date:'2026-11-2'+i,amountBs:9000,assignedUsd:9}))}
    }]}),now)[0];
  assert.ok(cfg?.restore);
  const bank=[...cfg.restore.quota,...cfg.quota].map((q,i)=>({id:'m'+i,fecha:q.date,referencia:q.reference,banco:'BNC',tipo:'credito_ingreso',
    monto_bs:q.amountBs/100,estado_conciliacion:i<3?'conciliado':'pendiente',
    vinculado_id:i<3?'s':null,vinculado_tipo:i<3?'venta':'otro',notas:'CASHEA_EXCEL_ROW:'+JSON.stringify({
      factura:i<3?cfg.target:cfg.source,orden:q.order,cuota:q.quota,fechaTransaccion:q.date,
      montoVES:q.amountBs/100,montoAsignado:q.assigned/100,tasaCambio:1000})}));
  const sale={id:'s',numero_factura:'VALID',fecha:'2026-11-17',estado:'completada',total_usd:50,cliente_nombre:'Alice',
    pagos:[{id:'cas',cuenta:'Cashea',monto_equivalente_usd:30}],total_cashea_pendiente_usd:3,estado_cashea:'conciliado_parcial',
    cashea_abonos:cfg.restore.quota.map(q=>({factura:cfg.target,cuota:q.quota,orden:q.order,referencia:q.reference,
      fecha:q.date,monto_aplicado_usd:q.assigned/100,monto_ves:q.amountBs/100}))};
  let saved={bank,sale};
  const run=async(apply:boolean,fail=false)=>{
    const draft=structuredClone(saved);
    let locked=false;
    const query:CasheaQuery=async(sql,p=[])=>{
      if(sql.startsWith('LOCK TABLE')) {locked=true;return {rows:[]};}
      if(sql.startsWith('SELECT referencia, notas'))return {rows:draft.bank.filter(b=>b.id===p[0]&&b.estado_conciliacion==='pendiente')};
      if(sql.includes("estado IS DISTINCT FROM 'anulada'"))return {rows:[]};
      if(sql.startsWith('SELECT id, numero_factura, '))return {rows:['VALID','s'].includes(p[0])?[draft.sale]:[]};
      if(sql.startsWith('SELECT id, fecha,'))return {rows:draft.bank.filter(b=>b.referencia===p[0]||b.id===p[0])};
      if(sql.startsWith('SELECT id FROM bank_reconciliations'))return {rows:draft.bank.filter(b=>b.referencia===(p[1]??p[0])&&b.id!==p[0])};
      if(sql.startsWith('SELECT 1 FROM')||sql.startsWith('SELECT s.id FROM'))return {rows:[]};
      assert.ok(locked,sql);
      if(sql.startsWith("UPDATE bank_reconciliations SET estado_conciliacion='pendiente'")){
        const b=draft.bank.find(x=>x.id===p[0]&&x.vinculado_id===p[1]);
        assert.ok(b);Object.assign(b,{estado_conciliacion:'pendiente',vinculado_id:null,vinculado_tipo:'otro',notas:b.notas+p[2]});return {rows:[b]};
      }
      if(sql.startsWith('UPDATE sales_transactions SET cashea_abonos')){
        Object.assign(draft.sale,{cashea_abonos:[],total_cashea_pendiente_usd:p[1],estado_cashea:'pendiente_banco'});return {rows:[draft.sale]};
      }
      if(sql.startsWith('UPDATE sales_transactions SET pagos')){
        Object.assign(draft.sale,{pagos:JSON.parse(p[1]),cashea_abonos:JSON.parse(p[2]),total_cashea_pendiente_usd:p[3],estado_cashea:p[4]});return {rows:[draft.sale]};
      }
      if(sql.startsWith("UPDATE bank_reconciliations SET estado_conciliacion='conciliado'")){
        const b=draft.bank.find(x=>x.id===p[0]);assert.ok(b);if(fail&&b.id==='m4')return {rows:[]};
        Object.assign(b,{estado_conciliacion:'conciliado',vinculado_tipo:p[1],vinculado_id:p[2]});return {rows:[b]};
      }
      assert.fail(sql);
    };
    if (!apply)return previewTemporaryCasheaOrder(query,'m3',cfg,'owner','2026-12-12',false);
    const result=await applyTemporaryCasheaOrder(query,'m3',cfg,'owner','2026-12-12');
    saved=draft;
    return result;
  };
  const v=await run(false) as {balances?:number[],previousActual?:number,released?:number}|null;
  assert.ok(v?.balances);
  assert.deepEqual([v.previousActual,v.released,...v.balances],[3,3,30,20,10]);
  await assert.rejects(run(true,true),/No se aplicó nada/);
  assert.deepEqual(saved,{bank,sale});
  const result=await run(true) as {balances:number[]};
  assert.deepEqual(result.balances,[30,20,10]);
  assert.deepEqual(saved.bank.map(b=>b.estado_conciliacion),['pendiente','pendiente','pendiente','conciliado','conciliado']);
  assert.deepEqual(saved.bank.map(b=>b.monto_bs),bank.map(b=>b.monto_bs));
  assert.ok(saved.bank[0].notas.startsWith(bank[0].notas+' | '));
  assert.equal(saved.sale.total_cashea_pendiente_usd,10);
  assert.equal(saved.sale.cashea_abonos.length,2);
  await assert.rejects(run(true),/vista previa válida/);
});

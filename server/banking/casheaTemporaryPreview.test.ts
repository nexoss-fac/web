import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTemporaryCasheaOrder, previewTemporaryCasheaOrder, readTemporaryPreviewConfig } from './casheaTemporaryPreview.ts';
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

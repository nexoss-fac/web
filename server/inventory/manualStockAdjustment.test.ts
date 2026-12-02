import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adjustNeonStock, MANUAL_STOCK_SCHEMA, mergeManualStockMovements, parseStockAdjustment } from './manualStockAdjustment.ts';

const op = (n: number, delta: number, reason = 'Prueba') => parseStockAdjustment({
  operationId: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  delta, type: delta < 0 ? 'salida_ajuste' : 'entrada', reason,
})!;

test('accepts only bounded, nonzero quantities with the correct sign', () => {
  assert.equal(op(1, 0), null);
  assert.equal(op(1, 0.00001), null);
  assert.equal(op(1, Infinity), null);
  assert.equal(op(1,-1)?.delta,-1);
  assert.equal(op(1,0.125)?.delta,0.125);
  assert.equal(parseStockAdjustment({ ...op(1, 1), type:'salida_ajuste' }),null);
  assert.equal(parseStockAdjustment({ ...op(1, 1), operationId:'not-an-id' }),null);
});

test('merges old movements with the new ledger, without duplicating operations', () => {
  const old = [{ id:'0',fecha:'2026-12-01' },{id:'1',fecha:'2026-12-01'}];
  const committed = [{id:'1',fecha:'2026-12-02'}];
  assert.deepEqual(mergeManualStockMovements(committed,old),[committed[0],old[0]]);
});

const runtime = process.env.PGLITE_TEST_MODULE;
test('PostgreSQL persists one variant and its movement together, with safe replay and rollback', { skip: !runtime }, async () => {
  const { PGlite } = await import(runtime!);
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE shoe_products(id text PRIMARY KEY,nombre text,sku text,talla numeric,marca text,stock numeric(14,4),costo numeric,stock_minimo numeric,updated_at timestamptz DEFAULT now());
      INSERT INTO shoe_products(id,nombre,sku,talla,marca,stock,costo,stock_minimo) VALUES
        ('shoe-42','Zapato ficticio','PRUEBA-42',42,'Marca ficticia',3,11.5,1),
        ('shoe-44','Zapato ficticio','PRUEBA-44',44,'Marca ficticia',7,11.5,1);
      ${MANUAL_STOCK_SCHEMA};
      ALTER TABLE manual_inventory_adjustments ADD CONSTRAINT test_only_failure CHECK ((movement->>'motivo') <> 'FALLO');`);
    const tag = Object.assign((parts: TemplateStringsArray,...values: unknown[]) => ({
      text: parts.reduce((sql,part,index)=>sql+(index?'$'+index:'')+part,''),
      values,
    }), {
      transaction: (queries: Array<{text:string;values:unknown[]}>) => db.transaction(async (tx: any) => {
        const results=[]; for(const q of queries) results.push((await tx.query(q.text,q.values)).rows); return results;
      }),
    }) as unknown as Parameters<typeof adjustNeonStock>[0];
    const change=(n:number,delta:number,reason?:string)=>adjustNeonStock(tag,'shoe-42',op(n,delta,reason),'actor-fixture','Administrador',2);
    const plus=await change(1,2);
    assert.equal(plus.success,true);
    if(plus.success) {assert.equal(plus.stock,5);assert.equal(plus.movement.stock_anterior,3);assert.equal(plus.movement.costo_unitario_bs,23);}
    const minus=await change(2,-1);
    assert.equal(minus.success,true);
    if(minus.success) assert.equal(minus.stock,4);
    const duplicate=await change(1,2);
    assert.equal(duplicate.success && duplicate.alreadyApplied,true);
    assert.deepEqual(await change(1,3),{success:false,code:'OPERACION_DISTINTA'});
    assert.deepEqual(await change(3,-5),{success:false,code:'CANTIDAD_INVALIDA',stock:4});
    assert.deepEqual(await adjustNeonStock(tag,'missing',op(4,1),'actor-fixture','Administrador',2),{success:false,code:'PRODUCTO_NO_ENCONTRADO'});
    await assert.rejects(change(5,10,'FALLO'));
    assert.deepEqual((await db.query('SELECT id, stock::float AS stock FROM shoe_products ORDER BY id')).rows,[{id:'shoe-42',stock:4},{id:'shoe-44',stock:7}]);
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM manual_inventory_adjustments')).rows[0].n,2);
  } finally { await db.close(); }
});

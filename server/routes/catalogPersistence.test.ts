import test from 'node:test';
import assert from 'node:assert/strict';
import { persistCatalog, CatalogConflict } from './catalogPersistence.ts';
const product = {id:'fixture',name:'Test',sku:'SKU',price:'12.34',cost:'1.20',stock:'0',kind:'product',unitOfMeasure:'unidad',tracksStock:true,brand:'',barcode:null,variant:''};
function fake(opts: {existing?: boolean; duplicate?: boolean; count?: number; fail?: boolean; rounded?: boolean} = {}) {
  const calls: string[] = [];
  const query = async (sql: string, params?: unknown[]) => {
    calls.push(sql);
    if (sql.startsWith('SELECT id, stock')) return {rows:opts.existing?[{id:'fixture',stock:'2.5000'}]:[]};
    if (sql.startsWith('SELECT id FROM')) return {rows:opts.duplicate?[{id:'other'}]:[]};
    if (sql.startsWith('SELECT count')) return {rows:[{total:String(opts.count??0)}]};
    if (/^(INSERT|UPDATE)/.test(sql)) { if(opts.fail) throw Error('synthetic failure'); assert.equal(params?.[0],'fixture'); return {rows:[{id:'fixture',precio:params?.[5],costo:opts.rounded?'1.23':params?.[6]}]}; }
    return {rows:[]};
  };
  return {calls,query};
}
test('create uses transaction, lock and commit',async()=>{const f=fake();assert.equal((await persistCatalog(f.query,product,'commerce',5,'create')).saved,true);assert.equal(f.calls.at(-1),'COMMIT');assert.ok(f.calls.some(s=>s.startsWith('LOCK TABLE')));});
test('update preserves stock and legacy fields',async()=>{const f=fake({existing:true});await persistCatalog(f.query,{...product,stock:'2.5'},'commerce',5,'update');const sql=f.calls.find(s=>s.startsWith('UPDATE'))!;assert.ok(!/stock|categoria|genero|modelo/.test(sql));});
for(const [name,opts,body,mode,status] of [
 ['duplicate',{duplicate:true},product,'create',409],['quota',{count:5},product,'create',403],['existing',{existing:true},product,'create',409],['missing',{},product,'update',404],['stock change',{existing:true},product,'update',409],['initial stock',{}, {...product,stock:'1'},'create',409]
] as const) test(name,async()=>{const f=fake(opts);await assert.rejects(persistCatalog(f.query,body,'commerce',5,mode),e=>e instanceof CatalogConflict&&e.status===status);assert.equal(f.calls.at(-1),'ROLLBACK');assert.ok(!f.calls.some(s=>/^(INSERT|UPDATE)/.test(s)));});
test('database failure rolls back',async()=>{const f=fake({fail:true});await assert.rejects(persistCatalog(f.query,product,'commerce',5,'create'));assert.equal(f.calls.at(-1),'ROLLBACK');});

test('rejects rounded cost and rolls back instead of reporting success', async () => {
  const f = fake({ rounded: true });
  await assert.rejects(persistCatalog(f.query, {...product,cost:'1.2345'}, 'commerce', 5, 'create'), e => e instanceof CatalogConflict && e.status === 409);
  assert.equal(f.calls.at(-1), 'ROLLBACK');
});

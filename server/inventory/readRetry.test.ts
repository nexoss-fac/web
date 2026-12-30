import test from 'node:test';
import assert from 'node:assert/strict';
import { isTransientDatabaseReadError, retryDatabaseRead, loadInventoryStoreRows } from './readRetry.ts';

const transportFailure = () => new TypeError('terminated', { cause: Object.assign(new Error('HTTP/2 stream terminated'), { code: 'ERR_HTTP2_STREAM_ERROR' }) });
const noWait = async () => {};

test('recognizes nested transport failures exposed by Node or Neon', () => {
  assert.equal(isTransientDatabaseReadError(transportFailure()), true);
  assert.equal(isTransientDatabaseReadError(Object.assign(new Error('wrapped'), { sourceError: transportFailure() })), true);
  assert.equal(isTransientDatabaseReadError(Object.assign(new Error('auth denied'), { code: '28P01' })), false);
  assert.equal(isTransientDatabaseReadError(Object.assign(new Error('bad query'), { code: '42601' })), false);
});

test('read succeeds after a single transient retry', async () => {
  let calls = 0;
  const pauses: number[] = [];
  const result = await retryDatabaseRead(async () => {
    if (++calls === 1) throw transportFailure();
    return [{ id: 'sample' }];
  }, async (ms) => { pauses.push(ms); });
  assert.deepEqual(result, [{ id: 'sample' }]);
  assert.equal(calls, 2);
  assert.deepEqual(pauses, [250]);
});

test('a persistent transport error is thrown after at most two attempts', async () => {
  let calls = 0;
  await assert.rejects(retryDatabaseRead(async () => { calls++; throw transportFailure(); }, noWait), /terminated/);
  assert.equal(calls, 2);
});

test('permanent errors are not retried', async () => {
  let calls = 0;
  await assert.rejects(retryDatabaseRead(async () => { calls++; throw Object.assign(new Error('bad query'), { code: '42601' }); }, noWait), /bad query/);
  assert.equal(calls, 1);
});

test('store entry point separates heavy reads, preserves exact data and retries only failed query', async () => {
  const sequence: string[] = [];
  let calls = 0;
  const result = await loadInventoryStoreRows({
    products: async () => { sequence.push('products'); if (++calls === 1) throw transportFailure(); return [{ id: 'p', imagen_url: 'data:image/png;base64,abc' }]; },
    expenses: async () => { sequence.push('expenses'); return [{ id: 'e', attachment: 'proof' }]; },
    sales: async () => [{ id: 's' }],
    reconciliations: async () => [{ id: 'b' }],
    closures: async () => [{ id: 'c' }],
    layaways: async () => [{ id: 'l' }],
    manualMovements: async () => [{ movement: { id: 'm' } }],
  }, false, noWait);
  assert.deepEqual(sequence, ['products', 'products', 'expenses']);
  assert.deepEqual(result, { products: [{ id: 'p', imagen_url: 'data:image/png;base64,abc' }], expenses: [{ id: 'e', attachment: 'proof' }], sales: [{ id: 's' }], reconciliations: [{ id: 'b' }], closures: [{ id: 'c' }], layaways: [{ id: 'l' }], manualMovements: [{ movement: { id: 'm' } }] });
});

test('omitCatalog does not query products and a terminal failure is not converted to empty success', async () => {
  const empty = async () => [];
  const reads = { products: async () => { throw new Error('should not run'); }, expenses: empty, sales: empty, reconciliations: empty, closures: empty, layaways: empty, manualMovements: empty };
  assert.deepEqual(await loadInventoryStoreRows(reads, true, noWait), { products: [], expenses: [], sales: [], reconciliations: [], closures: [], layaways: [], manualMovements: [] });
  await assert.rejects(loadInventoryStoreRows({ ...reads, products: async () => { throw transportFailure(); } }, false, noWait), /terminated/);
});

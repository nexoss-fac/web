import test from 'node:test';
import assert from 'node:assert/strict';
import { neonConfig } from '@neondatabase/serverless';
import { initDatabaseSchema } from '../db.ts';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';

test('initialization coalesces same-tenant cold reads, isolates other tenants and evicts failures', async () => {
  const originalFetch = neonConfig.fetchFunction;
  const counts = new Map<string, number>();
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  let failA = true;
  const context = (id: string, db = id) => ({
    companyId: id, uid: 'synthetic-admin', role: 'owner' as const,
    industryTemplate: 'footwear' as const,
    connectionString: 'postgresql://synthetic:synthetic@localhost/' + db,
  });
  const run = (id: string, db = id) => tenantStorageContext.run(context(id, db), initDatabaseSchema);
  neonConfig.fetchFunction = async (_url: string, init: RequestInit) => {
    const connection = new Headers(init.headers).get('Neon-Connection-String')!;
    const db = new URL(connection).pathname;
    counts.set(db, (counts.get(db) || 0) + 1);
    if (db === '/qa-a' && failA) {
      await gate;
      throw new Error('synthetic transport failure');
    }
    const body = JSON.parse(String(init.body));
    const empty = { fields: [], rows: [], rowCount: 0, command: 'CREATE', rowAsArray: true };
    return new Response(JSON.stringify(body.queries ? { results: body.queries.map(() => empty) } : empty), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const first = run('qa-a'), second = run('qa-a'), third = run('qa-a');
    const failedTogether = Promise.allSettled([first, second, third]);
    // B can finish while A is suspended; no company shares the pending promise.
    await run('qa-b');
    assert.equal(counts.get('/qa-a'), 1);
    const bCalls = counts.get('/qa-b')!;
    assert.ok(bCalls > 1);
    await run('qa-b');
    assert.equal(counts.get('/qa-b'), bCalls);
    unblock();
    const results = await failedTogether;
    assert.ok(results.every(result => result.status === 'rejected'));
    assert.equal(counts.get('/qa-a'), 1, 'DDL is never retried inside the failed request');
    failA = false;
    await Promise.all([run('qa-a'), run('qa-a')]);
    const aCalls = counts.get('/qa-a')!;
    assert.equal(aCalls, bCalls + 1);
    await run('qa-a');
    assert.equal(counts.get('/qa-a'), aCalls);
    // A tenant moved to a new DB must initialize its new connection.
    await run('qa-a', 'qa-new-db');
    assert.equal(counts.get('/qa-new-db'), bCalls);
  } finally {
    unblock();
    neonConfig.fetchFunction = originalFetch;
  }
});

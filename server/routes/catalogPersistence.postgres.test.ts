import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { persistCatalog, CatalogConflict } from './catalogPersistence.ts';

const database = process.env.CONTROL_PLANE_TEST_DATABASE_URL?.trim();
const migration = readFileSync(new URL('../../db/migrations/tenant/002_universal_catalog_readiness.sql', import.meta.url), 'utf8');
const item = {
  id: 'fixture', name: 'Producto ficticio', sku: 'SYNTH-01', brand: '', variant: 'Unidad',
  barcode: 'NX-TEST-1', price: '12.34', cost: '1.2345', stock: '0',
  kind: 'product', unitOfMeasure: 'unidad', tracksStock: true,
};

test('universal catalog: isolated tenants, exact decimals, rollback, migration retry and concurrent duplicates', { skip: !database && !process.env.GITHUB_ACTIONS }, async () => {
  // Never run this suite against a real tenant or remote service.
  assert.ok(database, 'CI must provide its disposable PostgreSQL service');
  const url = new URL(database);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname));
  assert.equal(url.pathname, '/nexoss_test');
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  const suffix = randomUUID().replaceAll('-', '');
  const names = [`catalog_a_${suffix}`, `catalog_b_${suffix}`];
  const admin = new Client({ connectionString: url.toString(), connectionTimeoutMillis: 5000 });
  const created: string[] = [];
  const clients: Client[] = [];
  const open = async (name: string) => {
    const target = new URL(url);
    target.pathname = '/' + name;
    const client = new Client({ connectionString: target.toString(), connectionTimeoutMillis: 5000 });
    clients.push(client);
    await client.connect();
    return client;
  };
  const schema = (stock: 'integer' | 'numeric(14,4)', cost: 'numeric(12,2)' | 'numeric(14,4)') => `
    CREATE TABLE public.shoe_products (
      id varchar(64) PRIMARY KEY, nombre varchar(255) NOT NULL, marca varchar(100) NOT NULL,
      modelo varchar(150), color varchar(80), genero varchar(50), categoria varchar(100),
      talla varchar(20) NOT NULL, sku varchar(80) NOT NULL, precio numeric(12,2) NOT NULL,
      costo ${cost} NOT NULL, stock ${stock} NOT NULL DEFAULT 0,
      stock_minimo numeric(14,4) NOT NULL DEFAULT 3, stock_maximo numeric(14,4) NOT NULL DEFAULT 30
    )`;
  const query = (client: Client) => (sql: string, params?: unknown[]) => client.query(sql, params);
  const conflict = (status: number) => (error: unknown) => error instanceof CatalogConflict && error.status === status;
  try {
    await admin.connect();
    for (const name of names) {
      await admin.query(`CREATE DATABASE "${name}"`);
      created.push(name);
    }
    const a = await open(names[0]);
    const b = await open(names[1]);
    await a.query(schema('numeric(14,4)', 'numeric(14,4)'));
    await b.query(schema('integer', 'numeric(12,2)'));
    await b.query("INSERT INTO shoe_products (id,nombre,marca,talla,sku,precio,costo,stock) VALUES ('old','Histórico','','Unidad','OLD',5,1.25,4)");

    // Rejected preflight must roll back even the added columns and preserve history.
    await assert.rejects(b.query(migration), /Tenant stock precision/);
    await b.query('ROLLBACK');
    const before = await b.query("SELECT stock, costo::text AS costo FROM shoe_products WHERE id='old'");
    assert.deepEqual(before.rows, [{stock: 4, costo: '1.25'}]);
    const columns = await b.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='shoe_products' AND column_name IN ('codigo_barras','updated_at')");
    assert.equal(columns.rowCount, 0);
    // Only the synthetic fixture receives a schema conversion.
    await b.query('ALTER TABLE shoe_products ALTER COLUMN stock TYPE numeric(14,4) USING stock::numeric');
    for (const client of [a, b]) {
      await client.query(migration);
      await client.query(migration);
      const index = await client.query("SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='shoe_products_universal_sku_lookup'");
      assert.equal(index.rowCount, 1);
    }
    await persistCatalog(query(a), item, 'food_manufacturing', 5, 'create');
    assert.equal((await a.query("SELECT costo::text AS cost FROM shoe_products WHERE id='fixture'")).rows[0].cost, '1.2345');
    // A tenant whose cost column cannot store four decimals must not silently round.
    await assert.rejects(persistCatalog(query(b), item, 'food_manufacturing', 5, 'create'), conflict(409));
    assert.equal((await b.query("SELECT id FROM shoe_products WHERE id='fixture'")).rowCount, 0);
    await persistCatalog(query(b), {...item, name:'Otro tenant', cost:'2.25'}, 'commerce', 5, 'create');
    assert.equal((await b.query("SELECT nombre FROM shoe_products WHERE id='fixture'")).rows[0].nombre, 'Otro tenant');
    assert.equal((await a.query("SELECT nombre FROM shoe_products WHERE id='fixture'")).rows[0].nombre, item.name);
    await a.query("UPDATE shoe_products SET stock=2.5000, modelo='Legado', stock_minimo=0 WHERE id='fixture'");
    await assert.rejects(persistCatalog(query(a), {...item, stock:'1'}, 'food_manufacturing', 5, 'update'), conflict(409));
    await persistCatalog(query(a), {...item, stock:'2.5', name:'Actualizado'}, 'food_manufacturing', 5, 'update');
    assert.deepEqual((await a.query("SELECT nombre,stock::text AS stock,modelo,stock_minimo::text AS minimo FROM shoe_products WHERE id='fixture'")).rows[0],
      {nombre:'Actualizado',stock:'2.5000',modelo:'Legado',minimo:'0.0000'});
    await assert.rejects(persistCatalog(query(a), {...item, id:'quota', sku:'OTHER', barcode:null}, 'commerce', 1, 'create'), conflict(403));
    const a2 = await open(names[0]);
    const candidates = await Promise.allSettled([
      persistCatalog(query(a), {...item,id:'racer1',sku:'RACE',barcode:null},'commerce',5,'create'),
      persistCatalog(query(a2), {...item,id:'racer2',sku:' race ',barcode:null},'commerce',5,'create'),
    ]);
    assert.equal(candidates.filter(r => r.status === 'fulfilled').length, 1);
    const rejected = candidates.find(r => r.status === 'rejected');
    assert.ok(rejected && conflict(409)(rejected.reason));
    assert.equal((await a.query("SELECT id FROM shoe_products WHERE lower(sku)='race'")).rowCount, 1);
    assert.equal((await b.query("SELECT id FROM shoe_products WHERE lower(sku)='race'")).rowCount, 0);
  } finally {
    await Promise.allSettled(clients.map(client => client.end()));
    try {
      for (const name of created.reverse()) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    } finally { await admin.end(); }
  }
});

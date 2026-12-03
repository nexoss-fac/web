import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { dentalSurfacesFor, emptyDentalChart, surfaceLabel, validateDentalChartSave } from '../../src/domain/dentalOdontogram.ts';
import { appendDentalOdontogram, readDentalOdontogram, registerDentalOdontogramRoutes } from './dentalOdontogramRoutes.ts';
import { initDentalOdontogramSchema, type DentalOdontogramSql } from './dentalOdontogramSchema.ts';
import type { TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';

const mark = { tooth: '16', surface: 'occlusal', note: ' Anotación ficticia ' };
const mixed = { dentition: 'mixed', marks: [mark, { tooth: '51', surface: 'incisal', note: 'Nota temporal' }], notes: ' Control ' };

test('valida dentición mixta, conserva ambas denticiones y normaliza observaciones', () => {
  const data = validateDentalChartSave({ revision: 2, chart: mixed });
  assert.equal(data?.revision, 2);
  assert.equal(data?.chart.notes, 'Control');
  assert.equal(data?.chart.marks[0].note, 'Anotación ficticia');
  assert.equal(data?.chart.marks[1].tooth, '51');
  assert.equal(surfaceLabel('internal', '18'), 'Palatina');
  assert.equal(surfaceLabel('internal', '45'), 'Lingual');
  assert.ok(dentalSurfacesFor('84').includes('occlusal'));
  assert.ok(dentalSurfacesFor('63').includes('incisal'));
});

test('rechaza datos extra, versiones inválidas, piezas inválidas, caras incompatibles y duplicados', () => {
  const base = { revision: 0, chart: mixed };
  for (const payload of [null, { ...base, revision: '2' }, { ...base, revision: -1 }, { ...base, author: 'inventado' },
    { ...base, chart: { ...mixed, marks: [mark, mark] } }, { ...base, chart: { ...mixed, marks: [{ ...mark, tooth: '99' }] } },
    { ...base, chart: { ...mixed, marks: [{ ...mark, tooth: '11' }] } },
    { ...base, chart: { ...mixed, marks: [{ ...mark, tooth: '16', surface: 'incisal' }] } },
    { ...base, chart: { ...mixed, marks: [{ ...mark, note: '\0' }] } },
    { ...base, chart: { ...mixed, marks: [{ ...mark, note: '   ' }] } },
    { ...base, chart: { ...mixed, marks: [{ ...mark, note: 'a'.repeat(241) }] } },
  ]) assert.equal(validateDentalChartSave(payload), null);
});

test('la persistencia enlaza empresa y paciente y no actualiza versiones previas', async () => {
  const queries: Array<{ text: string; args: unknown[] }> = [];
  const mock = (async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const text = parts.join('?');
    queries.push({ text, args });
    return text.startsWith('SELECT 1') ? [{ ok: true }] : [{ revision: 3, author: 'Odontóloga ficticia', savedAt: '2026-12-02' }];
  }) as unknown as DentalOdontogramSql;
  const scope = { companyId: 'empresa-ficticia', patientId: 'paciente-ficticio' };
  const actor = { uid: 'uid-ficticio', name: 'Odontóloga ficticia' };
  await appendDentalOdontogram(mock, scope, actor, 2, emptyDentalChart());
  assert.equal(queries.length, 2);
  assert.match(queries[1].text, /INSERT INTO health_dental_odontogram_versions/);
  assert.match(queries[1].text, /WHERE company_id = \? AND patient_id = \?/);
  assert.match(queries[1].text, /ON CONFLICT \(company_id, patient_id, revision\) DO NOTHING/);
  assert.doesNotMatch(queries[1].text, /DO UPDATE|DELETE FROM/);
  assert.deepEqual(queries[1].args, ['empresa-ficticia', 3, JSON.stringify(emptyDentalChart()), 'uid-ficticio', 'Odontóloga ficticia', 'paciente-ficticio', 2, 'empresa-ficticia', 'paciente-ficticio']);
});

const packagePath = process.env.DENTAL_ODONTOGRAM_PGLITE_MODULE;
test('API local y PostgreSQL de prueba: guarda, reabre, aísla, controla rol y secuencia', { skip: !packagePath }, async () => {
  const company = '00000000-1111-4222-8333-000000000001';
  const owner = '00000000-1111-4222-8333-000000000010';
  const envKey = 'NEXOSS_DENTAL_OWNER_CLINICAL_GRANT';
  const previousGrant = process.env[envKey];
  process.env[envKey] = company + ':' + owner;
  const { PGlite } = await import(packagePath!);
  const pg = new PGlite();
  const sql = (async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const query = parts.map((part, index) => part + (index < args.length ? '$' + (index + 1) : '')).join('');
    return (await pg.query(query, args)).rows;
  }) as unknown as DentalOdontogramSql;
  await pg.exec(`CREATE TABLE health_patients (id VARCHAR(64) PRIMARY KEY);
    INSERT INTO health_patients VALUES ('paciente-ficticio'), ('segundo-paciente');
    CREATE TABLE health_professional_profiles (
      company_id text, user_id text, full_name text, professional_title text,
      specialty text, mpps text, cmeb text
    );
    INSERT INTO health_professional_profiles VALUES
      ('clinica-ficticia','doctor-1','Odontóloga ficticia','Dra.','Test','123','123')`);
  await initDentalOdontogramSchema(sql);
  await initDentalOdontogramSchema(sql);
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    // Synthetic upstream tenant context for exercising the HTTP contract only.
    (req as TenantAuthenticatedRequest).tenant = {
      platformUserId: req.get('x-test-platform-user'),
      companyId: req.get('x-test-company') || 'clinica-ficticia', uid: req.get('x-test-uid') || 'doctor-1',
      role: (req.get('x-test-role') || 'doctor') as 'doctor', industryTemplate: 'health',
      healthSpecialty: req.get('x-test-general') ? undefined : 'dentistry',
    };
    next();
  });
  registerDentalOdontogramRoutes(app, { getSql: () => sql, initialize: async () => {} });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = 'http://127.0.0.1:' + address.port + '/api/health/patients/';
  const send = (patient = 'paciente-ficticio', data?: unknown, headers: Record<string, string> = {}, query = '') =>
    fetch(baseUrl + patient + '/odontogram' + query, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
  try {
    const scopeHeaders = { 'x-test-role': 'owner', 'x-test-company': company, 'x-test-platform-user': owner };
    assert.equal((await (await send('segundo-paciente', undefined, scopeHeaders)).json()).canEdit, true);
    assert.equal((await send('segundo-paciente', { revision: 0, chart: mixed }, scopeHeaders)).status, 409);
    assert.equal((await send('segundo-paciente', { revision: 0, chart: mixed }, { ...scopeHeaders, 'x-test-platform-user': 'someone-else' })).status, 403);
    await pg.query('INSERT INTO health_professional_profiles VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [company, 'owner-with-profile', 'Odontóloga propietaria ficticia', 'Dra.', 'Test', '123', '123']);
    const ownerWrite = await send('segundo-paciente', { revision: 0, chart: mixed }, { ...scopeHeaders, 'x-test-uid': 'owner-with-profile' });
    assert.equal(ownerWrite.status, 201);
    assert.equal((await ownerWrite.json()).author, 'Odontóloga propietaria ficticia');
    const empty = await send();
    assert.equal(empty.status, 200);
    assert.equal(empty.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await empty.json(), { chart: null, revision: 0, latestRevision: 0, history: [], nextBefore: null, canEdit: true });
    assert.equal((await send('no-existe')).status, 404);
    assert.equal((await send('paciente-ficticio', undefined, { 'x-test-general': 'yes' })).status, 403);
    assert.equal((await send('paciente-ficticio', undefined, { 'x-test-role': 'cashier' })).status, 403);
    assert.equal((await send('paciente-ficticio', { revision: 0, chart: mixed }, { 'x-test-role': 'owner' })).status, 403);
    assert.equal((await send('paciente-ficticio', { revision: 0, chart: mixed }, { 'x-test-uid': 'doctor-sin-perfil' })).status, 409);
    assert.equal((await send('paciente-ficticio', { revision: 0, chart: mixed, author: 'Falso' })).status, 400);
    const write = await send('paciente-ficticio', { revision: 0, chart: mixed });
    assert.equal(write.status, 201);
    const saved = await write.json();
    assert.equal(saved.author, 'Odontóloga ficticia');
    assert.equal(saved.revision, 1);
    assert.ok(Date.parse(saved.savedAt));
    assert.equal(saved.chart.marks.length, 2);
    const stale = await send('paciente-ficticio', { revision: 0, chart: emptyDentalChart() });
    assert.equal(stale.status, 409);
    const concurrent = await Promise.all([send('paciente-ficticio', { revision: 1, chart: emptyDentalChart() }),
      send('paciente-ficticio', { revision: 1, chart: emptyDentalChart() })]);
    assert.deepEqual(concurrent.map(response => response.status).sort(), [201, 409]);
    const latest = await (await send('paciente-ficticio', undefined, { 'x-test-role': 'owner' })).json();
    assert.equal(latest.revision, 2);
    assert.equal(latest.canEdit, false);
    assert.equal(latest.chart.marks.length, 0);
    assert.deepEqual(latest.history.map((entry: { revision: number }) => entry.revision), [2, 1]);
    const previous = await (await send('paciente-ficticio', undefined, {}, '?revision=1')).json();
    assert.equal(previous.latestRevision, 2);
    assert.deepEqual(previous.chart, saved.chart);
    assert.equal((await send('paciente-ficticio', undefined, {}, '?revision=4')).status, 404);
    assert.equal((await send('paciente-ficticio', undefined, {}, '?revision=bad')).status, 400);
    assert.equal((await (await send('paciente-ficticio', undefined, { 'x-test-company': 'otra-clinica-ficticia' })).json()).revision, 0);
    assert.equal((await (await send('segundo-paciente')).json()).revision, 0);
    const first = validateDentalChartSave({ revision: 0, chart: mixed })!.chart;
    const scope = { companyId: 'clinica-ficticia', patientId: 'paciente-ficticio' };
    for (let revision = 2; revision < 29; revision++) {
      await appendDentalOdontogram(sql, scope, { uid: 'doctor-1', name: 'Odontóloga ficticia' }, revision, first);
    }
    const recent = await readDentalOdontogram(sql, scope, null, null);
    assert.ok(typeof recent !== 'string');
    assert.equal(recent.history.length, 25);
    const older = await readDentalOdontogram(sql, scope, null, recent.nextBefore);
    assert.ok(typeof older !== 'string');
    assert.deepEqual(older.history.map(entry => entry.revision), [4, 3, 2, 1]);
    assert.equal(older.nextBefore, null);
  } finally {
    if (previousGrant === undefined) delete process.env[envKey]; else process.env[envKey] = previousGrant;
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await pg.close();
  }
});

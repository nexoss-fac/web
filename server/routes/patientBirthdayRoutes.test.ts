import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { getNeonSql } from '../db.ts';
import { clinicBirthdayMatch } from '../../src/domain/patientBirthdays.ts';
import { registerPatientBirthdayRoutes } from './patientBirthdayRoutes.ts';

type Scope = { companyId: string; industryTemplate: string; role: string };
type Row = { id: string; first_name: string; last_name: string; birth_date: string | null; phone: string };
const sample: Record<string, Row[]> = {
  sonria: [
    { id: 'a', first_name: 'Paciente', last_name: 'Muestra', birth_date: '1984-02-29', phone: 'secret' },
    { id: 'b', first_name: 'Paciente', last_name: 'Prueba', birth_date: '1997-02-28', phone: 'secret' },
    { id: 'c', first_name: 'Fecha', last_name: 'Desconocida', birth_date: null, phone: 'secret' },
    { id: 'd', first_name: 'Otro', last_name: 'Día', birth_date: '1997-03-01', phone: 'secret' },
    { id: 'e', first_name: 'Fecha', last_name: 'Futura', birth_date: '2027-02-28', phone: 'secret' },
  ],
  intermed: [{ id: 'f', first_name: 'Otra', last_name: 'Clínica', birth_date: '1997-02-28', phone: 'secret' }],
};

async function fixture(t: { after: (fn: () => void) => void }, now: Date) {
  const scope = new AsyncLocalStorage<Scope>();
  const app = express();
  let queryCount = 0;
  let unavailable = false;
  app.use((req, _res, next) => {
    const companyId = req.get('x-test-authenticated-company');
    if (!companyId) return next();
    const tenant = { companyId, industryTemplate: req.get('x-test-industry') || 'health', role: req.get('x-test-role') || 'doctor' };
    Object.assign(req, { tenant });
    return scope.run(tenant, next);
  });
  const sql = (async (strings: TemplateStringsArray, currentDate: string, month: number, day: number, includeLeapDay: boolean) => {
    queryCount++;
    assert.match(strings.join('?'), /SELECT id, first_name, last_name FROM health_patients/);
    assert.match(strings.join('?'), /birth_date <= \?::date/);
    assert.match(strings.join('?'), /EXTRACT\(MONTH FROM birth_date\)/);
    assert.match(strings.join('?'), /EXTRACT\(DAY FROM birth_date\)/);
    return sample[scope.getStore()!.companyId].filter(row => {
      if (!row.birth_date || row.birth_date > currentDate) return false;
      const [, candidateMonth, candidateDay] = row.birth_date.split('-').map(Number);
      return candidateMonth === month && (candidateDay === day || (includeLeapDay && candidateDay === 29));
    });
  }) as unknown as NonNullable<ReturnType<typeof getNeonSql>>;
  registerPatientBirthdayRoutes(app, { getSql: () => unavailable ? null : sql, initialize: async () => {}, now: () => now });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>(resolve => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    queryCount: () => queryCount,
    setUnavailable: () => { unavailable = true; },
    request: (headers?: Record<string, string>) => fetch(`http://127.0.0.1:${port}/api/health/patient-birthdays/today?companyId=intermed&date=2026-03-01`, { headers }),
  };
}

test('Caracas date changes at 04:00 UTC and a Feb 29 birthday appears once per year', () => {
  assert.deepEqual(clinicBirthdayMatch(new Date('2026-03-01T03:59:59Z')), { date: '2026-02-28', month: 2, day: 28, includeLeapDay: true });
  assert.deepEqual(clinicBirthdayMatch(new Date('2026-03-01T04:00:00Z')), { date: '2026-03-01', month: 3, day: 1, includeLeapDay: false });
  assert.equal(clinicBirthdayMatch(new Date('2028-02-28T12:00:00Z')).includeLeapDay, false);
  assert.deepEqual(clinicBirthdayMatch(new Date('2028-02-29T12:00:00Z')), { date: '2028-02-29', month: 2, day: 29, includeLeapDay: false });
});

test('the endpoint returns only the current tenant and day, with the minimum private fields', async t => {
  const api = await fixture(t, new Date('2026-03-01T00:00:00Z'));
  const [a, b] = await Promise.all([
    api.request({ 'x-test-authenticated-company': 'sonria', 'x-company-id': 'intermed' }),
    api.request({ 'x-test-authenticated-company': 'intermed', 'x-company-id': 'sonria', 'x-test-role': 'owner' }),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await a.json(), { date: '2026-02-28', patients: [
    { id: 'a', firstName: 'Paciente', lastName: 'Muestra' },
    { id: 'b', firstName: 'Paciente', lastName: 'Prueba' },
  ] });
  assert.deepEqual(await b.json(), { date: '2026-02-28', patients: [
    { id: 'f', firstName: 'Otra', lastName: 'Clínica' },
  ] });
});

test('blocks unverified sessions, unrelated roles, and non-clinical tenants without querying patient data', async t => {
  const api = await fixture(t, new Date('2026-02-28T12:00:00Z'));
  for (const headers of [{}, { 'x-test-authenticated-company': 'sonria', 'x-test-role': 'cashier' },
    { 'x-test-authenticated-company': 'sonria', 'x-test-industry': 'footwear', 'x-test-role': 'owner' }]) {
    const response = await api.request(headers);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
  }
  assert.equal(api.queryCount(), 0);
});

test('returns an empty result or explicit service error without exposing patient details', async t => {
  const api = await fixture(t, new Date('2026-03-06T12:00:00Z'));
  const identity = { 'x-test-authenticated-company': 'sonria', 'x-test-role': 'admin' };
  const empty = await api.request(identity);
  assert.deepEqual(await empty.json(), { date: '2026-03-06', patients: [] });
  api.setUnavailable();
  const unavailable = await api.request(identity);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: 'El aviso de cumpleaños no está disponible.' });
});

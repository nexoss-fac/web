import test from 'node:test';
import assert from 'node:assert/strict';
import { clinicLocalAppointmentInstant, clinicalAppointmentDuration, clinicalTimeZone } from './clinicalAppointmentTime.ts';
test('Caracas appointment stores an absolute instant independently of the server timezone', () => {
 assert.equal(clinicLocalAppointmentInstant('2026-12-03T19:24','America/Caracas'),'2026-12-03T23:24:00.000Z');
 assert.equal(clinicLocalAppointmentInstant('2026-12-03T23:30','America/Caracas'),'2026-12-04T03:30:00.000Z');
});
test('rejects invalid date, nonexistent and ambiguous local times and invalid duration', () => {
 assert.equal(clinicLocalAppointmentInstant('2026-02-31T08:00','UTC'),null);
 assert.equal(clinicLocalAppointmentInstant('2026-03-08T02:30','America/New_York'),null);
 assert.equal(clinicLocalAppointmentInstant('2026-11-01T01:30','America/New_York'),null);
 assert.equal(clinicalTimeZone('no/such'),null);
 assert.equal(clinicalAppointmentDuration(0),null);
 assert.equal(clinicalAppointmentDuration(30.5),null);
 assert.equal(clinicalAppointmentDuration(30),30);
});

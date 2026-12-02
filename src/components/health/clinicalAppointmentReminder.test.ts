import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildClinicalAppointmentCalendar, calendarReminderAlarm, clinicalReminderLinks, internationalWhatsAppNumber,
  prepareClinicalReminder, singleEmailAddress,
} from './clinicalAppointmentReminder.ts';

const now = new Date('2030-01-05T13:00:00Z');
const appointment = {
  id: 'fake-internal-appointment-only',
  startsAt: '2030-01-07T09:30:00-04:00',
  durationMinutes: 30,
  status: 'scheduled',
};

test('requires a saved upcoming appointment with an absolute, calendar-valid start', () => {
  assert.equal(prepareClinicalReminder({ ...appointment, id: '' }, undefined, now), null);
  assert.equal(prepareClinicalReminder({ ...appointment, status: 'cancelled' }, undefined, now), null);
  assert.equal(prepareClinicalReminder({ ...appointment, status: 'completed' }, undefined, now), null);
  assert.equal(prepareClinicalReminder({ ...appointment, status: 'no_show' }, undefined, now), null);
  assert.equal(prepareClinicalReminder({ ...appointment, startsAt: '2030-01-07T09:30' }, undefined, now), null);
  assert.equal(prepareClinicalReminder({ ...appointment, startsAt: '2030-01-07T09:30-00:00' }, undefined, now), null);
  assert.equal(prepareClinicalReminder({ ...appointment, startsAt: '2030-02-30T09:30Z' }, undefined, now), null);
  assert.equal(prepareClinicalReminder({ ...appointment, startsAt: '2030-01-07T24:25Z' }, undefined, now), null);
  assert.equal(prepareClinicalReminder({ ...appointment, startsAt: '2030-01-05T13:00Z' }, undefined, now), null);
  assert.equal(prepareClinicalReminder({ ...appointment, durationMinutes: 0 }, undefined, now), null);
  assert.equal(prepareClinicalReminder(appointment, 'Fake/Zone', now), null);
  assert.ok(prepareClinicalReminder({ ...appointment, status: 'confirmed' }, undefined, now));
  assert.equal(prepareClinicalReminder({ ...appointment, startsAt: '2030-01-07 13:30:00+00' }, undefined, now)?.start.toISOString(), '2030-01-07T13:30:00.000Z');
});

test('uses clinic time regardless of timestamp offset and only prepares generic content', () => {
  const clinical = { ...appointment, patientName: 'Paciente Demo', reason: 'Dato sensible', doctor: 'Profesional Demo', note: 'Nota sensible' };
  const caracas = prepareClinicalReminder(clinical, 'America/Caracas', now)!;
  const utc = prepareClinicalReminder(clinical, 'UTC', now)!;
  assert.match(caracas.message, /9:30/);
  assert.match(caracas.message, /hora de Venezuela/);
  assert.notEqual(caracas.displayTime, utc.displayTime);
  assert.equal(caracas.start.toISOString(), utc.start.toISOString());
  assert.doesNotMatch(caracas.message, /Paciente Demo|Dato sensible|Profesional Demo|Nota sensible|fake-internal/);
});

test('rejects invalid phone and multiple or injectable email recipients', () => {
  assert.equal(internationalWhatsAppNumber('+58 (414) 555-0101'), '584145550101');
  assert.equal(internationalWhatsAppNumber('0058 414 555 0101'), '584145550101');
  assert.equal(internationalWhatsAppNumber('0414-555-0101'), null);
  assert.equal(internationalWhatsAppNumber('+58 4145550101 x10'), null);
  assert.equal(internationalWhatsAppNumber('+584145550101\n+584145550102'), null);
  assert.equal(internationalWhatsAppNumber('+9999999999999999'), null);
  assert.equal(singleEmailAddress('turnos.demo+uno@example.com'), 'turnos.demo+uno@example.com');
  assert.equal(singleEmailAddress('uno@example.com,dos@example.com'), null);
  assert.equal(singleEmailAddress('uno@example.com?bcc=x'), null);
  assert.equal(singleEmailAddress('uno@example.com\nCc:dos@example.com'), null);
});

test('builds explicit click-to-draft links without patient record or unused channels', () => {
  const reminder = prepareClinicalReminder(appointment, undefined, now)!;
  const links = clinicalReminderLinks(reminder, { phone: '+58 (414) 555-0101', email: 'turnos.demo+uno@example.com' });
  const wa = new URL(links.whatsApp!);
  assert.equal(wa.origin, 'https://wa.me');
  assert.equal(wa.pathname, '/584145550101');
  assert.equal(wa.searchParams.get('text'), reminder.message);
  const mail = new URL(links.emailDraft!);
  assert.equal(decodeURIComponent(mail.pathname), 'turnos.demo+uno@example.com');
  assert.equal(mail.searchParams.get('subject'), 'Recordatorio de cita');
  assert.equal(mail.searchParams.get('body'), reminder.message);
  assert.doesNotMatch(links.whatsApp! + links.emailDraft!, /fake-internal/);
  assert.deepEqual(clinicalReminderLinks(reminder, {phone:'0414 5550101',email:'fake'}), {number:null,email:null,whatsApp:null,emailDraft:null});
});

test('calendar uses absolute UTC times, a stable opaque UID and a private alarm only', async () => {
  const reminder = prepareClinicalReminder(appointment, undefined, now)!;
  const ics = await buildClinicalAppointmentCalendar(reminder, now);
  assert.match(ics, /DTSTART:20300107T133000Z\r\nDTEND:20300107T140000Z/);
  assert.match(ics, /DTSTAMP:20300105T130000Z/);
  assert.match(ics, /CLASS:PRIVATE\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-P1D/);
  assert.doesNotMatch(ics, /ATTENDEE|ORGANIZER|LOCATION|fake-internal/);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(ics.split('\r\n').every(line => Buffer.byteLength(line, 'utf8') <= 75));
  const later = await buildClinicalAppointmentCalendar(reminder, new Date('2030-01-07T12:00:00Z'));
  assert.equal(later.match(/^UID:(.*)/m)?.[1], ics.match(/^UID:(.*)/m)?.[1]);
  assert.match(later, /TRIGGER:-PT1H/);
  assert.equal(calendarReminderAlarm(reminder.start, new Date('2030-01-07T13:00:00Z')).trigger, '-PT15M');
  await assert.rejects(buildClinicalAppointmentCalendar(reminder, new Date('2030-01-07T13:30:00Z')));
});

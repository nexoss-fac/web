export const DEFAULT_CLINIC_TIME_ZONE = 'America/Caracas';

export type SavedClinicalAppointment = {
  id: string;
  startsAt: string | Date;
  durationMinutes: number;
  status: string;
};

export type ClinicalAppointmentRecipient = { phone?: string | null; email?: string | null };

type PreparedReminder = {
  appointmentId: string;
  start: Date;
  end: Date;
  displayTime: string;
  timeZone: string;
  message: string;
};

const activeStatus = new Set(['scheduled', 'confirmed']);
const absoluteDate = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}(?::?\d{2})?)$/i;
const title = 'Recordatorio de cita';
const calendarTitle = 'Cita programada';

function getInstant(value: string | Date): Date | null {
  if (value instanceof Date) {
    const date = new Date(value.getTime());
    return Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999 ? date : null;
  }
  if (typeof value !== 'string') return null;
  const match = absoluteDate.exec(value);
  if (!match) return null;
  const [, y, mm, dd, hh, min, seconds = '00', fractions = '', tz] = match;
  const [year, month, day] = [y, mm, dd].map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]
    || Number(hh) > 23 || Number(min) > 59 || Number(seconds) > 59) return null;
  const offset = tz.replace(':', '');
  const zone = offset.toUpperCase() === 'Z' ? 'Z' : offset.slice(0, 3) + ':' + (offset.slice(3) || '00');
  // -00:00 is used to indicate an unknown offset; don't guess an absolute date.
  if (zone === '-00:00') return null;
  const date = new Date(`${y}-${mm}-${dd}T${hh}:${min}:${seconds}.${fractions.padEnd(3, '0').slice(0, 3)}${zone}`);
  return Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999 ? date : null;
}

export function prepareClinicalReminder(
  appointment: SavedClinicalAppointment, timeZone = DEFAULT_CLINIC_TIME_ZONE, now = new Date(),
): PreparedReminder | null {
  if (typeof appointment.id !== 'string' || !appointment.id.trim() || appointment.id.length > 128
    || !activeStatus.has(appointment.status) || !Number.isInteger(appointment.durationMinutes)
    || appointment.durationMinutes < 5 || appointment.durationMinutes > 720) return null;
  const start = getInstant(appointment.startsAt);
  if (!start || !Number.isFinite(now.getTime()) || start.getTime() <= now.getTime()) return null;
  const end = new Date(start.getTime() + appointment.durationMinutes * 60_000);
  if (end.getUTCFullYear() > 9999) return null;
  try {
    const displayTime = new Intl.DateTimeFormat('es-VE', {
      dateStyle: 'full', timeStyle: 'short', timeZone,
    }).format(start);
    const timeZoneLabel = timeZone === DEFAULT_CLINIC_TIME_ZONE ? 'hora de Venezuela' : timeZone;
    return {
      appointmentId: appointment.id, start, end, displayTime, timeZone,
      message: `Recordatorio: tienes una cita programada para el ${displayTime} (${timeZoneLabel}). Si necesitas cambiarla, comunícate con el equipo que agendó tu cita.`,
    };
  } catch {
    return null;
  }
}

export function internationalWhatsAppNumber(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const formatted = value.trim();
  if (!/^(?:\+|00)[0-9 ()-]+$/.test(formatted) || formatted.length > 42) return null;
  const digits = formatted.replace(/^(?:\+|00)/, '').replace(/[ ()-]/g, '');
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

export function singleEmailAddress(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) return null;
  const email = value.trim();
  if (email.length > 254) return null;
  const parts = email.split('@');
  if (parts.length !== 2 || parts[0].length > 64) return null;
  const [local, domain] = parts;
  // Accept a single mailbox only. Reject lists, mailto header syntax and embedded whitespace.
  if (!/^[A-Za-z0-9_+\-]+(?:\.[A-Za-z0-9_+\-]+)*$/.test(local)
    || !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])$/i.test(domain)) return null;
  return email;
}

export function clinicalReminderLinks(reminder: PreparedReminder, recipient?: ClinicalAppointmentRecipient) {
  const number = internationalWhatsAppNumber(recipient?.phone);
  const email = singleEmailAddress(recipient?.email);
  return {
    number,
    email,
    whatsApp: number ? `https://wa.me/${number}?text=${encodeURIComponent(reminder.message)}` : null,
    emailDraft: email ? `mailto:${email.split('@').map(encodeURIComponent).join('@')}?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(reminder.message)}` : null,
  };
}

export function calendarReminderAlarm(start: Date, now = new Date()) {
  const remaining = (start.getTime() - now.getTime()) / 60_000;
  if (remaining >= 1445) return { trigger: '-P1D', label: '1 día antes' };
  if (remaining >= 65) return { trigger: '-PT1H', label: '1 hora antes' };
  if (remaining >= 17) return { trigger: '-PT15M', label: '15 minutos antes' };
  if (remaining >= 7) return { trigger: '-PT5M', label: '5 minutos antes' };
  return { trigger: 'PT0S', label: 'al comenzar' };
}

function toICalTimestamp(date: Date) {
  return date.toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z';
}

export async function buildClinicalAppointmentCalendar(reminder: PreparedReminder, now = new Date()): Promise<string> {
  if (!Number.isFinite(now.getTime()) || reminder.start <= now) throw new Error('La cita ya comenzó.');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('nexoss.calendar.private.v1:' + reminder.appointmentId));
  const uid = Array.from(new Uint8Array(digest).subarray(0, 20), byte => byte.toString(16).padStart(2, '0')).join('');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//NEXOSS//Recordatorio de cita//ES', 'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT', `UID:${uid}@nexoss.local`, `DTSTAMP:${toICalTimestamp(now)}`,
    `DTSTART:${toICalTimestamp(reminder.start)}`, `DTEND:${toICalTimestamp(reminder.end)}`,
    `SUMMARY:${calendarTitle}`, 'CLASS:PRIVATE',
    'BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:${calendarReminderAlarm(reminder.start, now).trigger}`,
    `DESCRIPTION:${title}`, 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

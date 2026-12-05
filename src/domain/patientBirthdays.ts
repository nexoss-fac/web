const clinicCalendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Caracas', year: 'numeric', month: '2-digit', day: '2-digit',
});

export type PatientBirthday = { id: string; firstName: string; lastName: string };
export type PatientBirthdaysToday = { date: string; patients: PatientBirthday[] };

export function clinicBirthdayDate(now = new Date()): string {
  const parts = clinicCalendar.formatToParts(now);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

export function clinicBirthdayMatch(now = new Date()) {
  const date = clinicBirthdayDate(now);
  const [year, month, day] = date.split('-').map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  // A Feb 29 birthday appears exactly once every year: Feb 28 in common years.
  return { date, month, day, includeLeapDay: month === 2 && day === 28 && !leapYear };
}

export function clinicalTimeZone(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 80 || !/^[A-Za-z0-9_+/-]+$/.test(value)) return null;
  try { return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone; }
  catch { return null; }
}
function partsAt(date: number, zone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  return ['year','month','day','hour','minute'].map(key=>Number(parts.find(p=>p.type===key)?.value));
}
function asUtc(parts: number[]) {
  return Date.UTC(parts[0],parts[1]-1,parts[2],parts[3],parts[4]);
}
export function clinicLocalAppointmentInstant(local: unknown, zone: string): string | null {
  if (typeof local !== 'string' || !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) || !clinicalTimeZone(zone)) return null;
  const fields=local.match(/\d+/g)!.map(Number);
  const desired=asUtc(fields);
  if (new Date(desired).toISOString().slice(0,16)!==local) return null;
  // Infer possible offsets near this local date and reject skipped or ambiguous wall times.
  const samples=[desired-24*3600000,desired,desired+24*3600000];
  const offsets=new Set(samples.map(ts=>asUtc(partsAt(ts,zone))-ts));
  const matches=[...offsets].map(offset=>desired-offset).filter(ts=>asUtc(partsAt(ts,zone))===desired);
  return matches.length===1?new Date(matches[0]).toISOString():null;
}
export function clinicalAppointmentDuration(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value<5 || value>720) return null;
  return value;
}

import { useEffect, useRef, useState } from 'react';
import {
  buildClinicalAppointmentCalendar, calendarReminderAlarm, clinicalReminderLinks, prepareClinicalReminder,
  type ClinicalAppointmentRecipient, type SavedClinicalAppointment,
} from './clinicalAppointmentReminder';

type Props = {
  appointment: SavedClinicalAppointment;
  recipient?: ClinicalAppointmentRecipient;
  timeZone?: string;
};

export function ClinicalAppointmentShare({ appointment, recipient, timeZone }: Props) {
  const [error, setError] = useState('');
  const [creatingCalendarFile, setCreatingCalendarFile] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const reminder = prepareClinicalReminder(appointment, timeZone);
  if (!reminder) return null;
  const links = clinicalReminderLinks(reminder, recipient);
  const alarm = calendarReminderAlarm(reminder.start);
  const actionClass = 'inline-flex rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:opacity-50';

  async function downloadCalendar() {
    if (!reminder || creatingCalendarFile) return;
    setError('');
    setCreatingCalendarFile(true);
    try {
      const file = await buildClinicalAppointmentCalendar(reminder);
      if (!mounted.current) return;
      const url = URL.createObjectURL(new Blob([file], { type: 'text/calendar;charset=utf-8' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'cita-programada.ics';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
    } catch {
      if (mounted.current) setError('No se pudo crear el archivo. Verifica que la cita siga programada e inténtalo otra vez.');
    } finally {
      if (mounted.current) setCreatingCalendarFile(false);
    }
  }

  return <details className="mt-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">
    <summary className="cursor-pointer font-medium text-slate-900">Compartir cita o añadir al calendario</summary>
    <div className="mt-3 space-y-2">
      <p className="text-xs">Solo se incluye la fecha y la hora. Verifica los datos del destinatario y que haya autorizado este canal.</p>
      <p className="rounded-md bg-slate-100 p-2 text-sm">{reminder.message}</p>
      {links.number && <p className="break-all text-xs">WhatsApp: +{links.number}</p>}
      {links.email && <p className="break-all text-xs">Correo: {links.email}</p>}
      <div className="flex flex-wrap gap-2">
        {links.whatsApp && <a href={links.whatsApp} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
          className={actionClass}>Abrir borrador en WhatsApp</a>}
        {links.emailDraft && <a href={links.emailDraft} className={actionClass}>Abrir borrador de correo</a>}
        <button type="button" onClick={() => void downloadCalendar()} disabled={creatingCalendarFile}
          className={actionClass}>Descargar cita (.ics)</button>
      </div>
      {!links.whatsApp && <p className="text-xs">Para WhatsApp, guarda un número internacional válido en la ficha (por ejemplo, con +58 para Venezuela).</p>}
      {!links.emailDraft && <p className="text-xs">Para correo, guarda una dirección válida en la ficha.</p>}
      <p className="text-xs">El archivo propone un aviso {alarm.label}. Impórtalo en tu calendario y verifica la alarma. Aquí no se envía ni se programa ningún mensaje automáticamente.</p>
      {error && <p role="alert" className="text-xs text-red-800">{error}</p>}
    </div>
  </details>;
}

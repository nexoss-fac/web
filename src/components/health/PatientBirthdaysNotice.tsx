import React, { useEffect, useState } from 'react';
import { Cake } from 'lucide-react';
import { clinicBirthdayDate, type PatientBirthdaysToday } from '../../domain/patientBirthdays';

type Props = { companyId: string; revision: number; onOpenPatient: (patientId: string) => void };

export function PatientBirthdaysNotice({ companyId, revision, onOpenPatient }: Props) {
  const [today, setToday] = useState(clinicBirthdayDate);
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const [notice, setNotice] = useState<{ companyId: string; date: string; patients: PatientBirthdaysToday['patients'] }>();
  const [problem, setProblem] = useState(false);

  useEffect(() => {
    const checkDate = () => setToday(clinicBirthdayDate());
    const timer = window.setInterval(checkDate, 30_000);
    window.addEventListener('focus', checkDate);
    document.addEventListener('visibilitychange', checkDate);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', checkDate);
      document.removeEventListener('visibilitychange', checkDate);
    };
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [companyId, today]);

  useEffect(() => {
    const request = new AbortController();
    setProblem(false);
    void fetch('/api/health/patient-birthdays/today', {
      headers: { 'x-company-id': companyId }, signal: request.signal, cache: 'no-store',
    }).then(async response => {
      if (!response.ok) throw new Error('No se pudo consultar el aviso.');
      const data: PatientBirthdaysToday = await response.json();
      if (request.signal.aborted) return;
      if (data.date !== today || !Array.isArray(data.patients)) {
        const currentDate = clinicBirthdayDate();
        if (currentDate !== today) { setToday(currentDate); return; }
        throw new Error('No se pudo confirmar la fecha del aviso.');
      }
      setNotice({ companyId, ...data });
    }).catch(() => {
      if (!request.signal.aborted) {
        setNotice(undefined);
        setProblem(true);
      }
    });
    return () => request.abort();
  }, [companyId, today, revision, retry]);

  if (problem) return (
    <p className="text-sm text-slate-600">No se pudo consultar el aviso de cumpleaños.{' '}
      <button type="button" onClick={() => setRetry(value => value + 1)} className="font-semibold text-teal-900 underline">Reintentar</button>
    </p>
  );
  if (notice?.companyId !== companyId || notice.date !== today || !notice.patients.length) return null;
  const count = notice.patients.length;
  return (
    <section aria-label="Aviso interno: cumpleaños de pacientes" className="rounded-xl border border-teal-200 bg-teal-50 p-4 text-slate-900">
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
        className="flex w-full flex-wrap items-center justify-between gap-2 rounded text-left text-sm font-semibold text-teal-900 focus-visible:outline focus-visible:outline-teal-700">
        <span className="flex items-center gap-2"><Cake aria-hidden className="h-4 w-4" />Cumpleaños de hoy ({count})</span>
        <span>{open ? 'Ocultar pacientes' : 'Ver pacientes'}</span>
      </button>
      {open && <ul className="mt-2 max-h-48 overflow-y-auto">
        {notice.patients.map(patient => (
          <li key={patient.id}>
            <button type="button" onClick={() => onOpenPatient(patient.id)} className="w-full rounded px-2 py-2 text-left text-sm hover:bg-white focus-visible:outline focus-visible:outline-teal-700">
              {[patient.firstName, patient.lastName].filter(Boolean).join(' ')}
            </button>
          </li>
        ))}
      </ul>}
    </section>
  );
}

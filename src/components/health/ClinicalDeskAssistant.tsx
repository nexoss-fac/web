import React, { useId, useState } from 'react';
import { Bot, CalendarDays, ClipboardPlus, Search, X } from 'lucide-react';

export function ClinicalDeskAssistant({ floating, onFind, onAppointments, onHistory }: {
  floating: boolean; onFind: () => void; onAppointments: () => void; onHistory: () => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const actions = [
    { title:'Buscar expediente', description:'Ubica un paciente dentro de esta clínica.', icon:Search, onClick:onFind },
    { title:'Citas y recordatorios', description:'Consulta las citas del paciente y prepara un recordatorio.', icon:CalendarDays, onClick:onAppointments },
    { title:'Completar historia médica', description:'Abre los campos clínicos para revisar o completar.', icon:ClipboardPlus, onClick:onHistory },
  ];
  return <div className={floating ? 'fixed bottom-24 right-4 z-30 flex flex-col items-end gap-2 lg:bottom-7' : 'relative'}>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={()=>setOpen(value=>!value)}
      className="flex items-center gap-2 rounded-full border border-teal-200 bg-white px-3 py-2 text-sm font-semibold text-teal-900 shadow-sm">
      <Bot className="h-4 w-4" aria-hidden /> Asistente clínico
    </button>
    {open && <section id={id} aria-label="Atajos clínicos" className={(floating?'order-first ':'absolute right-0 top-12 z-30 ')+ 'w-[min(21rem,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-3 shadow-xl'}>
      <div className="flex items-center justify-between"><h3 className="text-sm font-semibold">Asistente clínico</h3>
        <button type="button" className="rounded p-1" aria-label="Cerrar asistente clínico" onClick={()=>setOpen(false)}><X className="h-4 w-4" /></button></div>
      <p className="my-2 text-xs text-slate-600">Atajos de esta clínica. No envía datos ni modifica el expediente por su cuenta.</p>
      {actions.map(({title,description,icon:Icon,onClick})=><button key={title} type="button" className="flex w-full gap-2 rounded-lg p-2 text-left text-sm hover:bg-teal-50" onClick={()=>{setOpen(false);onClick();}}>
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-teal-900" aria-hidden /><span><strong className="block">{title}</strong><span className="block text-xs text-slate-600">{description}</span></span>
      </button>)}
    </section>}
  </div>;
}

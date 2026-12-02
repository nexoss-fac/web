import React, { useId, useState } from 'react';
import { ClinicalDictation } from './ClinicalDictation';
import { appendClinicalDictation, type DentalDictationField } from './guidedDentalFields';

export function DentalGuidedDictation({ contextKey, fields, form, onChange }: {
  contextKey: string;
  fields: DentalDictationField[];
  form: Record<string, string>;
  onChange: (field: string, value: string) => void;
}) {
  const id = useId();
  const [selected, setSelected] = useState<string>('');
  const field = fields.find(item => item.key === selected);
  const remaining = field ? field.limit - (form[field.key]?.length ?? 0) - (form[field.key] ? 1 : 0) : 0;
  const [notice, setNotice] = useState('');
  if (!fields.length) return null;
  return <section className="mb-4 space-y-2 rounded-xl border border-teal-100 bg-teal-50 p-3">
    <h3 className="text-sm font-semibold text-teal-950">Llenar la ficha con dictado</h3>
    <p className="text-xs text-teal-950">Elige un campo, dicta y revisa lo que se entendió. Incorporar texto no guarda el expediente. Cambiar de campo descarta el borrador de voz que aún no incorporaste.</p>
    <label htmlFor={id} className="block text-sm font-semibold">Campo que vas a dictar</label>
    <select id={id} value={selected} onChange={event => { setSelected(event.target.value); setNotice(''); }} className="w-full rounded-lg border border-teal-200 bg-white px-3 py-2 text-sm">
      <option value="">Selecciona un campo</option>
      {fields.map(option => <option key={option.key} value={option.key}>{option.label}{form[option.key]?.trim() ? ' (con texto)' : ''}</option>)}
    </select>
    {field && remaining > 0 && <ClinicalDictation key={field.key} contextKey={contextKey + ':' + field.key}
      label={field.label} maxLength={remaining} onApply={draft => {
        const value = appendClinicalDictation(form[field.key] || '', draft, field.limit);
        if (value === null) { setNotice('No se incorporó el dictado. Revisa la longitud del campo.'); return; }
        onChange(field.key, value);
        setNotice('Texto incorporado a ' + field.label + '. Falta revisar y guardar la ficha.');
      }} />}
    {field && remaining <= 0 && <p className="text-xs">Este campo no tiene espacio disponible. Edita el texto existente antes de agregar más.</p>}
    {notice && <p role="status" className="text-xs text-teal-950">{notice}</p>}
  </section>;
}

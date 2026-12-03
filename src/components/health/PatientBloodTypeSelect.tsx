import React from 'react';

const options = ['A+', 'A−', 'B+', 'B−', 'AB+', 'AB−', 'O+', 'O−'] as const;
const codes = options.map(option => option.replace('−','-'));

export function PatientBloodTypeSelect({id,value,onChange,className}:{
  id:string; value:string; onChange:(value:string)=>void;className?:string;
}) {
  const nonstandard = Boolean(value && !codes.includes(value));
  return <select id={id} value={value} onChange={event=>onChange(event.target.value)} className={className}>
    <option value="">No registrado / No confirmado</option>
    {nonstandard && <option value={value}>Valor previo: {value} (sin confirmar)</option>}
    {options.map((label,index)=><option key={label} value={codes[index]}>{label}</option>)}
  </select>;
}

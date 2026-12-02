export type ClinicalMedicationInput = { name:string; activeIngredient:string; strength:string; presentation:string; reference:string };
export type ClinicalMedication = ClinicalMedicationInput & { id:string };
const bounds = {name:100,activeIngredient:100,strength:45,presentation:75,reference:180} as const;
export function normalizeMedicationSearch(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu,'').trim().toLocaleLowerCase('es').replace(/\s+/g,' ');
}
export function validateMedicationCatalogInput(body:unknown):ClinicalMedicationInput|null {
  if (!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!Object.hasOwn(bounds,key))) return null;
  const fields=body as Record<string,unknown>, out={} as ClinicalMedicationInput;
  for (const key of Object.keys(bounds) as (keyof typeof bounds)[]) {
    const value=fields[key];
    if(typeof value!=='string'||/[\p{Cc}\p{Cf}]/u.test(value))return null;
    const clean=value.trim().normalize('NFC');
    if(!clean||clean.length>bounds[key])return null;
    out[key]=clean;
  }
  return out;
}
export function catalogMedicationLabel(item:ClinicalMedicationInput) {
  return [item.activeIngredient,item.strength,item.presentation].join(' · ');
}
export function filterClinicalMedications(entries:ClinicalMedication[],query:string) {
  const key=normalizeMedicationSearch(query);
  if(key.length<2)return [];
  const parts=key.slice(0,240).split(' ').slice(0,8);
  return entries.filter(entry=>{
    const target=normalizeMedicationSearch([entry.name,entry.activeIngredient,entry.strength,entry.presentation].join(' '));
    return parts.every(part=>target.includes(part));
  }).slice(0,8);
}
export const prescriptionDoseFormats = ['___ mg','___ mL','___ unidad(es)','___ comprimido(s)'] as const;
export const prescriptionFrequencyFormats = ['Cada ___ horas','___ veces al día','En los días ___','En el horario ___'] as const;
export function hasUnfilledPrescriptionSlots(...fields:unknown[]) {
  return fields.some(value=>typeof value==='string'&&/_{2,}/.test(value));
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {addClinicalMedication,archiveClinicalMedication,initializeClinicalMedicationCatalog,readClinicalMedicationCatalog} from './clinicalMedicationCatalog.ts';
import {catalogMedicationLabel,filterClinicalMedications,hasUnfilledPrescriptionSlots,validateMedicationCatalogInput,prescriptionDoseFormats,prescriptionFrequencyFormats} from '../../src/domain/clinicalMedicationCatalog.ts';
const sample={name:'Producto ficticio Azul',activeIngredient:'Principio fictício',strength:'Concentración de prueba',presentation:'Envase de prueba',reference:'Catálogo ficticio de pruebas'};
test('search by name and ingredient, never by patient criteria; reject unapproved keys',()=>{
 const entries=[{...sample,id:'test1'}];
 assert.deepEqual(filterClinicalMedications(entries,'principio ficticio'),entries);
 assert.deepEqual(filterClinicalMedications(entries,'azul'),entries);
 assert.equal(filterClinicalMedications(entries,'x').length,0);
 assert.equal(validateMedicationCatalogInput({...sample,dosage:'inappropriate'}),null);
 assert.equal(validateMedicationCatalogInput({...sample,reference:''}),null);
 assert.equal(catalogMedicationLabel(sample),'Principio fictício · Concentración de prueba · Envase de prueba');
});
test('every dose/frequency format has an explicit blank, rejected until completed',()=>{
 for(const f of [...prescriptionDoseFormats,...prescriptionFrequencyFormats]) assert.equal(hasUnfilledPrescriptionSlots(f),true);
 assert.equal(hasUnfilledPrescriptionSlots('',undefined,'Texto revisado'),false);
});
const pgPath=process.env.DENTAL_ODONTOGRAM_PGLITE_MODULE;
test('catalog data is separated by tenant; duplicate rows cannot silently replace material', {skip:!pgPath}, async()=>{
 const {PGlite}=await import(pgPath!);
 const db=new PGlite();
 try {
  const sql=(async(parts:TemplateStringsArray,...args:unknown[])=>{
   const query=parts.map((part,i)=>part+(i<args.length?'$'+(i+1):'')).join('');
   return (await db.query(query,args)).rows;
  }) as unknown as Parameters<typeof initializeClinicalMedicationCatalog>[0];
  await initializeClinicalMedicationCatalog(sql);
  const a={companyId:'clinic-a',uid:'doctor',role:'doctor' as const,industryTemplate:'health' as const};
  const b={...a,companyId:'clinic-b'};
  const first=await addClinicalMedication(sql,a,sample);
  assert.equal(first.status,201);
  assert.equal((await addClinicalMedication(sql,a,sample)).status,409);
  assert.equal((await readClinicalMedicationCatalog(sql,b.companyId)).length,0);
  if(first.status!==201)throw new Error('not inserted');
  assert.equal(await archiveClinicalMedication(sql,b,first.item.id),false);
  assert.equal(await archiveClinicalMedication(sql,a,first.item.id),true);
  assert.equal((await readClinicalMedicationCatalog(sql,a.companyId)).length,0);
  assert.equal((await addClinicalMedication(sql,a,sample)).status,201);
 } finally {await db.close();}
});

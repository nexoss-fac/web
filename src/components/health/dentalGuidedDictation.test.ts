import test from 'node:test';
import assert from 'node:assert/strict';
import { appendClinicalDictation, guidedDentalFields } from './guidedDentalFields.ts';
test('dictation only offers supported fields, never identifiers or prescriptions',()=>{
  const all=[{key:'address',label:'Dirección',wide:true},{key:'allergies',label:'Alergias',wide:true},{key:'nationalId',label:'Cédula'}];
  assert.deepEqual(guidedDentalFields('patient',all,new Set(['allergies'])),[{key:'allergies',label:'Alergias',limit:2000}]);
  assert.deepEqual(guidedDentalFields('prescription',all,new Set(['allergies'])),[]);
});
test('adds only explicitly applied text and does not truncate or overwrite prior entries',()=>{
  assert.equal(appendClinicalDictation('nota manual','  texto revisado  ',30),'nota manual\ntexto revisado');
  assert.equal(appendClinicalDictation('nota manual','demasiado largo',12),null);
  assert.equal(appendClinicalDictation('nota','\0',500),null);
  assert.equal(appendClinicalDictation('nota','   ',500),null);
});

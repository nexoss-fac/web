import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isIntermedMedicalHistory, readGuidedConditions, writeGuidedConditions, readGuidedHabits, writeGuidedHabits } from './clinicalWorkflow.ts';
import { addIndicationSection, patientClinicalHistory, recentMedicationNames, removeEmptyIndicationSections, addClinicalReportOutline, removeEmptyClinicalReportHeadings, printableClinicalDocument } from './clinicalWorkflow.ts';

test('only names from prior records are selectable, deduped and capped', () => {
  assert.deepEqual(recentMedicationNames([
    { medication_name: ' Medicamento ficticio A ', dosage: 'No copiar' } as { medication_name: string },
    { medication_name: 'medicamento ficticio a' }, { medication_name: 12 },
    { medication_name: 'Medicamento ficticio B' }, {},
  ]), ['Medicamento ficticio A', 'Medicamento ficticio B']);
  assert.equal(recentMedicationNames(Array.from({ length: 40 }, (_, i) => ({ medication_name: 'Ejemplo ' + i }))).length, 25);
});

test('editable indication section preserves existing notes and does not duplicate or prescribe', () => {
  const draft = addIndicationSection('Texto escrito por el médico', 'Seguimiento');
  assert.equal(draft, 'Texto escrito por el médico\nSeguimiento: ');
  assert.equal(addIndicationSection(draft, 'Seguimiento'), draft);
});

test('clinical history does not expose administrative data in edit form', () => {
  const history = patientClinicalHistory({ allergies: 'Dato ficticio', chronic_conditions: 'Antecedente ficticio', phone: 'prueba' });
  assert.equal(history.allergies, 'Dato ficticio');
  assert.equal(history.chronicConditions, 'Antecedente ficticio');
  assert.equal(history.currentMedications, '');
  assert.equal(Object.hasOwn(history, 'phone'), false);
});

test('empty guidance headings do not persist as patient instructions', () => {
  assert.equal(removeEmptyIndicationSections('Cómo usar:  \nSeguimiento: Texto del médico\nPrecauciones:'), 'Seguimiento: Texto del médico');
});

test('report outline preserves authored text; removes unfinished headings without auto-diagnosing', () => {
  const outline = addClinicalReportOutline('Motivo de consulta: texto ficticio');
  assert.match(outline, /Examen físico:/);
  assert.equal(addClinicalReportOutline(outline), outline);
  assert.equal(removeEmptyClinicalReportHeadings(outline), 'Motivo de consulta: texto ficticio');
});
test('print output uses saved patient-facing fields only', () => {
  const item = { medication_name:'Marcador ficticio', dosage:'Dosis escrita por el médico', patient_visible_content:'Informe visible', internal_notes:'Secreto no imprimible' };
  assert.deepEqual(printableClinicalDocument('reports', item).content, 'Informe visible');
  const recipe = printableClinicalDocument('prescriptions', item);
  assert.match(recipe.content, /Medicamento: Marcador ficticio/);
  assert.doesNotMatch(recipe.content, /Secreto|Informe visible/);
});

test('guided form is scoped to an authorized doctor in the Intermed medical workspace', () => {
  assert.equal(isIntermedMedicalHistory('Intermed Guayana', true, false), true);
  assert.equal(isIntermedMedicalHistory('INTERMED GUAYANA INTERMED GUAYANA', true, false), true);
  assert.equal(isIntermedMedicalHistory('Otra Intermed Guayana', true, false), false);
  assert.equal(isIntermedMedicalHistory('Intermed Guayana', false, false), false);
  assert.equal(isIntermedMedicalHistory('Intermed Guayana', true, true), false);
  assert.equal(isIntermedMedicalHistory('Sonría & Prestigio', true, false), false);
  assert.equal(isIntermedMedicalHistory('Ale Méndez Estética', true, false), false);
});

test('legacy history is not interpreted; marking and clearing a condition preserves the notes', () => {
  const notes = 'Asma negada en una consulta previa.\nAntecedente ficticio.';
  assert.deepEqual(readGuidedConditions(notes), { selected: [], notes });
  const legacyLine = 'Antecedentes seleccionados: Asma · Diabetes\nNota libre.';
  assert.deepEqual(readGuidedConditions(legacyLine), { selected: [], notes: legacyLine });
  const marked = writeGuidedConditions(['Diabetes', 'Asma'], notes);
  assert.deepEqual(readGuidedConditions(marked), { selected: ['Asma', 'Diabetes'], notes });
  assert.equal(writeGuidedConditions([], readGuidedConditions(marked).notes), notes);
});

test('habits round-trip; no consume is explicit and blank remains unassessed', () => {
  const notes = 'Texto anterior de hábitos';
  const stored = writeGuidedHabits({ Tabaco: '', Café: 'Habitual', Alcohol: 'No consume', Drogas: 'dato inválido' }, notes);
  assert.deepEqual(readGuidedHabits(stored), { statuses: { Alcohol: 'No consume', Café: 'Habitual' }, notes });
  assert.deepEqual(readGuidedHabits(notes), { statuses: {}, notes });
  const olderHabitLine = 'Hábitos registrados: Tabaco: No consume';
  assert.deepEqual(readGuidedHabits(olderHabitLine), { statuses: {}, notes: olderHabitLine });
  assert.equal(writeGuidedHabits({ Café: '' }, notes), notes);
});

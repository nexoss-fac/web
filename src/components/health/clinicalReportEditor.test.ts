import assert from 'node:assert/strict';
import test from 'node:test';
import { ageAtIssue, describeExamMeasures, insertReportList, mergeExamMeasureLines } from './clinicalReportEditor.ts';
import { removeEmptyClinicalReportHeadings } from './clinicalWorkflow.ts';

test('age uses Caracas calendar date at issuance and leaves absent, invalid and future dates blank', () => {
  assert.equal(ageAtIssue('2000-12-02',new Date('2026-12-02T02:00:00Z')),'25 años');
  assert.equal(ageAtIssue('2000-12-02',new Date('2026-12-02T04:00:00Z')),'26 años');
  assert.equal(ageAtIssue('2026-10-02',new Date('2026-12-02T04:00:00Z')),'2 meses');
  for (const value of ['',null,'2026-02-31','2026-12-03']) assert.equal(ageAtIssue(value,new Date('2026-12-02T04:00:00Z')),'');
});

test('measurements format manual inputs with units and do not infer absent values', () => {
  assert.deepEqual(describeExamMeasures({}),{lines:[]});
  assert.deepEqual(describeExamMeasures({pani:'120 / 80',fc:'81',spo2:'98',capillary:'2',weight:'60,4'}).lines,
    ['PANI: 120/80 mmHg','FC: 81 lpm','SatO₂: 98 %','Llenado capilar: 2 s','Peso: 60,4 kg']);
  assert.match(describeExamMeasures({pani:'120'}).error || '',/PANI/);
  assert.deepEqual(describeExamMeasures({capillary:'> 4'}).lines,['Llenado capilar: >4 s']);
  const draft = 'Antecedentes: Pendiente.\n\nExamen físico:\nFC: 70 lpm\nTexto del médico.\n\nImpresión diagnóstica:\n• Hallazgo.';
  const merged = removeEmptyClinicalReportHeadings(mergeExamMeasureLines(draft,['FC: 81 lpm']));
  assert.match(merged,/Examen físico:\nFC: 81 lpm\nTexto del médico\./);
  assert.match(merged,/Impresión diagnóstica:\n• Hallazgo\./);
  assert.doesNotMatch(merged,/70/);
  assert.equal(removeEmptyClinicalReportHeadings(mergeExamMeasureLines('', ['Peso: 60 kg'])),'Examen físico:\nPeso: 60 kg');
});

test('insert list markers below a heading and format selected items without changing surrounding text', () => {
  const heading = 'Impresión diagnóstica:';
  assert.equal(insertReportList(heading,heading.length,heading.length,false).text,heading+'\n• ');
  const full = 'Uno\nDos\nPárrafo';
  assert.equal(insertReportList(full,0,7,true).text,'1. Uno\n2. Dos\nPárrafo');
  assert.equal(removeEmptyClinicalReportHeadings(heading+'\n• '),'');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseReportRevision, reviseClinicalReport } from './clinicalReportRevision.ts';

test('report revisions accept only complete text and a valid positive version', () => {
  const valid = {title: ' Informe ', content: ' Texto ', revision: 1, provider: 'not editable'};
  assert.deepEqual(parseReportRevision(valid), {title: 'Informe', content: 'Texto', revision: 1});
  for (const row of [{...valid, title: ' '}, {...valid, content: 'x'.repeat(12001)}, {...valid, revision: 0}, {...valid, revision: '1'}, {...valid, revision: 1.25}]) {
    assert.equal(parseReportRevision(row), null);
  }
});

test('update binds the report, patient, original author and revision and archives old text in the same statement', async () => {
  let count = 0;
  const saved = await reviseClinicalReport(async (template, ...values) => {
    count++;
    assert.deepEqual(values, ['demo-report','demo-patient','demo-doctor',2,'Demo','Texto nuevo','demo-doctor']);
    const statement = template.join('?');
    assert.match(statement, /WHERE id = \? AND patient_id = \? AND created_by = \? AND revision = \?\s+FOR UPDATE/);
    assert.match(statement, /INSERT INTO health_patient_report_revisions/);
    assert.doesNotMatch(statement, /provider_name|issued_at|consultation_id/);
    return [{revision: 2}];
  }, 'demo-patient','demo-report','demo-doctor',{title:'Demo',content:'Texto nuevo',revision:2});
  assert.equal(saved, true);
  assert.equal(count, 1);
  assert.equal(await reviseClinicalReport(async () => [], 'demo-patient','demo-report','demo-doctor',{title:'Demo',content:'Texto',revision:1}), false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { appendDentalRadiographReview, readDentalRadiographReview } from './dentalRadiographReview.ts';
import { emptyDentalRadiographReview, parseDentalRadiographReview } from '../../src/domain/dentalRadiographReview.ts';

const initial = { ...emptyDentalRadiographReview(), findings: '  Hallazgo ficticio  ', nextStep: 'Correlacionar con la consulta de prueba' };
test('requires scoped clinician text and refuses caller-supplied attribution or conclusions from unreadable images', () => {
  const review = parseDentalRadiographReview({ revision: 0, assessment: initial });
  assert.equal(review?.assessment.findings, 'Hallazgo ficticio');
  assert.equal(parseDentalRadiographReview({ revision: 0, assessment: initial, reviewer: 'Otro' }), null);
  assert.equal(parseDentalRadiographReview({ revision: -1, assessment: initial }), null);
  assert.equal(parseDentalRadiographReview({ revision: 2147483647, assessment: initial }), null);
  assert.equal(parseDentalRadiographReview({ revision: 0, assessment: { ...initial, quality: 'limited' } }), null);
  const unreadable = { ...initial, quality: 'not-assessable', technicalLimits: 'Imagen movida', findings: '' };
  assert.ok(parseDentalRadiographReview({ revision: 0, assessment: unreadable }));
  assert.equal(parseDentalRadiographReview({ revision: 0, assessment: { ...unreadable, impression: 'No debe guardarse' } }), null);
  assert.equal(parseDentalRadiographReview({ revision: 0, assessment: { ...initial, technicalLimits: 'x'.repeat(1001) } }), null);
});

test('repository binds company, patient and radiograph; insert is immutable with revision guard', async () => {
  const calls: Array<{ query: string; params: unknown[] }> = [];
  const sql = (async (parts: TemplateStringsArray, ...params: unknown[]) => {
    calls.push({query: parts.map((part, i) => part + (i < params.length ? '$' + (i + 1) : '')).join(''), params});
    return [];
  }) as unknown as Parameters<typeof readDentalRadiographReview>[0];
  const scope = { companyId: 'company-a', patientId: 'patient-a', studyId: '44444444-1111-2222-3333-555555555555' };
  assert.equal(await readDentalRadiographReview(sql, scope, 1), null);
  assert.equal(await appendDentalRadiographReview(sql, scope, 1, initial, { uid: 'doctor-a', name: 'Profesional ficticia' }), null);
  assert.deepEqual(calls[0].params, [scope.companyId, scope.patientId, scope.studyId, 1, 1]);
  assert.match(calls[0].query, /s\.company_id=\$1 AND s\.patient_id=\$2 AND s\.id=\$3::uuid AND s\.kind='radiograph'/);
  assert.deepEqual(calls[1].params, [2, JSON.stringify(initial), 'doctor-a', 'Profesional ficticia', scope.companyId, scope.patientId, scope.studyId, 1]);
  assert.match(calls[1].query, /s\.company_id=\$5 AND s\.patient_id=\$6 AND s\.id=\$7::uuid AND s\.kind='radiograph'/);
  assert.match(calls[1].query, /\$8=\(SELECT coalesce\(max\(r\.revision\),0\)/);
  assert.match(calls[1].query, /ON CONFLICT \(company_id,patient_id,study_id,revision\) DO NOTHING/);
  assert.doesNotMatch(calls[1].query, /\bUPDATE\b|\bDELETE\b/);
});

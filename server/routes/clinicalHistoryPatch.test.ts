import assert from 'node:assert/strict';
import test from 'node:test';
import { updatePatientClinicalHistory, validateClinicalHistoryPatch } from './clinicalHistoryPatch.ts';

test('accepts a partial patch, trims text, and treats empty text as an explicit clear', () => {
  assert.deepEqual(validateClinicalHistoryPatch({ allergies: '', familyHistory: '  Nota ficticia  ' }), {
    valid: true,
    values: { allergies: '', familyHistory: 'Nota ficticia' },
  });
});

test('rejects malformed, empty and out-of-scope patches without exposing their input', () => {
  for (const input of [undefined, null, [], 'texto', {}, { allergies: null }, { allergies: 12 },
    { allergies: 'a\0b' }, { bloodType: 'X'.repeat(13) }, { familyHistory: 'a'.repeat(4001) },
    { phone: '555-0100' }, { id: 'otro-paciente' }, { role: 'owner' },
    JSON.parse('{"__proto__":{"allergies":"not clinical data"}}'),
  ]) {
    const result = validateClinicalHistoryPatch(input);
    assert.equal(result.valid, false);
    assert.equal('values' in result, false);
  }
});

test('binds text and patient ID; uses one UPDATE that preserves omitted data and returns only selected fields', async () => {
  const fictitiousPatient = { id: 'paciente-prueba', allergies: '', family_history: 'Caso de prueba' };
  const statementResults = async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const query = parts.map((part, index) => part + (index < values.length ? `$${index + 1}` : '')).join('');
    assert.deepEqual(values, [null, '', null, null, null, null, null, 'Caso de prueba', null, 'paciente-prueba']);
    assert.match(query, /^\s*UPDATE health_patients/);
    assert.match(query, /allergies = COALESCE\(\$2, allergies\)/);
    assert.match(query, /family_history = COALESCE\(\$8, family_history\)/);
    assert.match(query, /updated_at = NOW\(\)\s+WHERE id = \$10/);
    assert.doesNotMatch(query, /Caso de prueba|555|phone\s*=|RETURNING\s+\*/);
    return [fictitiousPatient];
  };
  assert.equal(await updatePatientClinicalHistory(
    statementResults as unknown as Parameters<typeof updatePatientClinicalHistory>[0],
    'paciente-prueba', { allergies: '', familyHistory: 'Caso de prueba' },
  ), fictitiousPatient);
});

test('returns null when no patient matches, with no upsert or secondary lookup', async () => {
  let calls = 0;
  const sql = (async () => { calls += 1; return []; }) as unknown as Parameters<typeof updatePatientClinicalHistory>[0];
  assert.equal(await updatePatientClinicalHistory(sql, 'paciente-ausente', { allergies: 'No indicado' }), null);
  assert.equal(calls, 1);
});

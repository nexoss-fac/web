import assert from 'node:assert/strict';
import test from 'node:test';
import {normalizeDentalEvaluation,dentalEvaluationPath,DENTAL_EVALUATION_LIMIT} from './dentalEvaluation.ts';
test('evaluation keeps separate clinician-authored observations and omits empty fields',()=>{
 assert.deepEqual(normalizeDentalEvaluation({intraoral:'  Observación de prueba ',extraoral:' ',periodontal:'Pendiente de revisar',studies:'Estudio ficticio'}),{intraoral:'Observación de prueba',periodontal:'Pendiente de revisar',studies:'Estudio ficticio'});
 for(const value of [{},{intraoral:' '},{extraoral:1},{authorId:'x'},{studies:'a'.repeat(DENTAL_EVALUATION_LIMIT+1)}])assert.equal(normalizeDentalEvaluation(value),null);
 assert.equal(dentalEvaluationPath('id/a'),'/api/health/patients/id%2Fa/dental-evaluation');
});

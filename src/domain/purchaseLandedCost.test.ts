import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateLandedFreight, normalizeLandedFreight, freightDuplicateKey } from './purchaseLandedCost.ts';

test('freight allocated proportionally by net goods value, not tax nor number of lines', () => {
  assert.deepEqual(allocateLandedFreight([{lineTotal:116,taxAmount:16},{lineTotal:232,taxAmount:32}],30),[10,20]);
  assert.deepEqual(allocateLandedFreight([{lineTotal:108.5,taxAmount:0},{lineTotal:108.5,taxAmount:0}],30),[15,15]);
});
test('cent rounding conserves the complete freight and stable tie breaking', () => {
  const lines = [1,1,1,0].map(lineTotal=>({lineTotal,taxAmount:0}));
  assert.deepEqual(allocateLandedFreight(lines,.05),[.02,.02,.01,0]);
  assert.deepEqual(allocateLandedFreight(lines,0),[0,0,0,0]);
  assert.throws(()=>allocateLandedFreight([{lineTotal:0,taxAmount:0}],1));
  assert.throws(()=>allocateLandedFreight([{lineTotal:1,taxAmount:2}],1));
});
test('freight requires valid cash amount and independent document', () => {
  assert.equal(normalizeLandedFreight(undefined),null);
  for (const amount of [-1,0,Infinity,NaN,1.001]) assert.throws(()=>normalizeLandedFreight({amount,carrier:'C',reference:'1'}));
  assert.throws(()=>normalizeLandedFreight({amount:1,carrier:'C',reference:''}));
  const a=normalizeLandedFreight({amount:30,carrier:' Transporte A ',reference:' 01-002 '})!;
  assert.deepEqual(a,{amount:30,carrier:'Transporte A',reference:'01-002'});
  assert.equal(freightDuplicateKey(a),freightDuplicateKey({amount:32,carrier:'transporte a',reference:'01002'}));
});

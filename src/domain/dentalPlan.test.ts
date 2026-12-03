import assert from 'node:assert/strict';
import test from 'node:test';
import {blankPlan,caracasDay,keepsDispatched,normalizeDentalPlan,planCharge,planRevision,planTotal,type PlanRow} from './dentalPlan.ts';
const a='12345678-1234-4321-9234-123456789010',b='22345678-1234-4321-9234-123456789010';
const row:PlanRow={id:a,stage:2,zone:'Pieza 11',service:'Servicio A',status:'accepted',price:'25,85'};
const input={...blankPlan(),rows:[row,{...row,id:b,stage:1,status:'deferred' as const,price:''}],validUntil:'2026-12-15'};
const sent=[{row_id:a,charge_id:b,created_at:''}];

test('normaliza, ordena y redondea solo a partir de centavos enteros',()=>{
 const plan=normalizeDentalPlan(input)!;
 assert.equal(plan.rows[0].id,b);assert.equal(planTotal(plan.rows),2585);
 for(const rejected of [
  {...input,validUntil:'2026-02-29'}, {...input,rows:[row,row]},
  {...input,rows:[{...row,price:'1.999'}]}, {...input,rows:[{...row,stage:0}]},
  {...input,rows:[{...row,status:'toString'}]}, {...input,rows:[{...row,service:'Servicio\nDiagnóstico'}]},
  {...input,rows:[]}, {...input,currency:'EUR'},
 ])assert.equal(normalizeDentalPlan(rejected),null);
 assert.equal(planRevision(0),true);assert.equal(planRevision('1'),false);
});

test('solo despacha elegidos, aceptados, vigentes y sin envío previo; excluye ubicación y notas',()=>{
 const plan={...normalizeDentalPlan(input)!,clarification:'dato privado'};
 assert.deepEqual(planCharge(plan,[a],[],'2026-12-15'),{lines:[{service:'Servicio A',quantity:1,unitCents:2585,totalCents:2585}],total:2585});
 for(const ids of [[b],[a,b],[a,a],[],[null]])assert.equal(planCharge(plan,ids,[],'2026-12-14'),null);
 assert.equal(planCharge(plan,[a],sent,'2026-12-14'),null);
 assert.equal(planCharge(plan,[a],[],'2026-12-16'),null);
 assert.equal(planCharge({...plan,validUntil:''},[a],[],'2026-12-14'),null);
 assert.equal(caracasDay(new Date('2026-12-16T01:00:00Z')),'2026-12-15');
});

test('conserva los montos y conceptos enviados, pero admite una evolución clínica',()=>{
 assert.equal(keepsDispatched(input,{...input,currency:'VES'},sent),false);
 assert.equal(keepsDispatched(input,{...input,rows:input.rows.slice(1)},sent),false);
 assert.equal(keepsDispatched(input,{...input,rows:[{...row,price:'28.40'}]},sent),false);
 assert.equal(keepsDispatched(input,{...input,rows:[{...row,status:'completed',price:'25.85',zone:'11 vestibular'}]},sent),true);
});

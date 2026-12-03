import assert from 'node:assert/strict';
import test from 'node:test';
import {clinicChargeLines,clinicMinorUnits} from './clinicBilling.ts';
test('exact currency math accepts a comma or dot without rounding a third decimal',()=>{
 assert.equal(clinicMinorUnits('23,07'),2307);
 assert.equal(clinicMinorUnits(' 0.29 '),29);
 for(const v of ['',0,'0','-3','10e5','3.004','2.600,99'])assert.equal(clinicMinorUnits(v),null);
 assert.equal(clinicChargeLines([{service:'Valoración',quantity:3,unitPrice:'0.29'}])?.total,87);
});
test('rejects malformed quantities or values beyond the document ceiling',()=>{
 for(const v of [[], [{service:'',quantity:1,unitPrice:'2'}],[{service:'A',quantity:'1',unitPrice:'2'}],[{service:'A',quantity:99,unitPrice:'9999999'}]])assert.equal(clinicChargeLines(v),null);
});

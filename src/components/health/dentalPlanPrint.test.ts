import assert from 'node:assert/strict';
import test from 'node:test';
import {blankPlan,type PlanVersion} from '../../domain/dentalPlan.ts';
import {buildDentalPlanActa} from './dentalPlanPrint.ts';
export const version:PlanVersion={revision:2,saved_at:'2026-12-03T01:00:00Z',author:{fullName:'Dra. Ejemplo',professionalTitle:'Odontóloga',specialty:'Odontología',mpps:'DEMO-1',cmeb:'DEMO-2'},plan:{...blankPlan(),validUntil:'2026-12-30',followUp:'2027-01-10',scope:'La valoración está incluida.\nLos estudios externos se cotizan aparte.',clarification:'Pidió aclarar el alcance de la segunda etapa.',rows:[{id:'12345678-1234-4321-9234-123456789010',stage:1,zone:'Sector anterior',service:'Valoración',status:'accepted',price:'35.20'},{id:'22345678-1234-4321-9234-123456789010',stage:2,zone:'Pieza <script>',service:'Servicio por confirmar',status:'proposed',price:''}]}};
export const fixture={companyName:'Clínica de prueba',address:'Sede de prueba',historyNumber:'HC-00001',document:'DEMO-ID',patientName:'Paciente ficticio'};
test('acta tiene identidad, secciones, fechas, firmas y es explícita sobre el consentimiento',()=>{
 const html=buildDentalPlanActa(version,{...fixture,logo:'https://example.invalid/logo.png'});
 for(const x of ['Dra. Ejemplo','HC-00001','DEMO-ID','Odontóloga','Pieza &lt;script&gt;', '30/12/2026', 'Acta de conocimiento','no autoriza un procedimiento','Firma del paciente','Por definir','https://example.invalid/logo.png','Sede de prueba'])assert.ok(html.includes(x),x);
 assert.ok(!html.includes('<script>'));
});
test('cuando hay representante no confunde el documento del paciente con el del firmante',()=>{
 const html=buildDentalPlanActa({...version,plan:{...version.plan,signer:'Representante ficticio',signerRelation:'Representante'}},fixture);
 assert.ok(html.includes('Firmante:</b> Representante ficticio'));
 assert.equal((html.match(/DEMO-ID/g)||[]).length,1);
});

test('el acta impresa solo muestra los números de registro que se suministraron',()=>{
 const author={...version.author,specialty:'',mpps:'',cmeb:' '};
 const empty=buildDentalPlanActa({...version,author},fixture);
 assert.ok(empty.includes('Dra. Ejemplo · Odontóloga'));
 assert.doesNotMatch(empty,/MPPS:|CMEB:/);
 const one=buildDentalPlanActa({...version,author:{...author,mpps:'DEMO-1'}},fixture);
 assert.match(one,/MPPS: DEMO-1/);
 assert.doesNotMatch(one,/CMEB:/);
 const full=buildDentalPlanActa(version,fixture);
 assert.match(full,/MPPS: DEMO-1 · CMEB: DEMO-2/);
});

test('un acta nueva muestra COV sin usar CMEB como sustituto',()=>{
 const dental=buildDentalPlanActa({...version,author:{fullName:'Dra. Ejemplo',professionalTitle:'Odontóloga',specialty:'',mpps:'A-1',cov:'B-2'}},fixture);
 assert.match(dental,/MPPS: A-1 · COV: B-2/);
 assert.doesNotMatch(dental,/CMEB:/);
 const historical=buildDentalPlanActa(version,fixture);
 assert.match(historical,/CMEB: DEMO-2/);
 assert.doesNotMatch(historical,/COV:/);
});

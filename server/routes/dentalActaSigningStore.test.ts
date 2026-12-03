import assert from 'node:assert/strict';
import test from 'node:test';
import {actaHash,codeHash,companySigningKey,credentials,signingKey,validateTrace} from './dentalActaSigningStore.ts';
import {createActaSnapshot,renderSignedActa} from './dentalActaSnapshot.ts';
import {blankPlan} from '../../src/domain/dentalPlan.ts';
import {actaPublicCsp,actaPublicPage} from './dentalActaPublicPage.ts';
const key='0a'.repeat(32);
const trace=[[[10,20],[120,180],[220,160],[320,235],[420,135]]];
test('genera credenciales efímeras, valida el trazo y exige habilitación explícita',()=>{
 const {token,digest,secret,code}=credentials(key);
 assert.equal(token.length,43);assert.equal(code.length,6);assert.equal(digest,actaHash(token));assert.equal(secret,codeHash(key,token,code));
 assert.notEqual(secret,codeHash(key,credentials(key).token,code));
 assert.equal(signingKey({NEXOSS_DENTAL_ACTA_OTP_KEY:key}),null);
 assert.equal(signingKey({NEXOSS_DENTAL_ACTA_OTP_KEY:key,NEXOSS_DENTAL_ACTA_SIGNING_ENABLED:'true'}),key);
 assert.deepEqual(validateTrace(trace),trace);
 for(const x of [[],[[[0,1]]],[[['<x>',0]]],[[[1,-1]]],[[[1001,0]]]])assert.equal(validateTrace(x),null);
});
test('el documento firmado se reconstruye del acta congelada, sin recursos de terceros',()=>{
 const v={revision:1,saved_at:'2026-12-03T00:00:00Z',plan:blankPlan(),author:{fullName:'Dra. Prueba',professionalTitle:'Odontóloga',specialty:'Odontología',mpps:'A',cmeb:'B'}};
 const id={patientName:'Paciente original',historyNumber:'HC-00001',companyName:'Clínica original',logo:'https://example.invalid/logotipo.png'};
 const snapshot=createActaSnapshot(v,id), digest=actaHash(snapshot);
 id.patientName='Paciente nuevo'; id.companyName='Clínica nueva';
 const html=renderSignedActa(snapshot,digest,trace,'2026-12-03T00:01:00Z','remote')!;
 assert.match(html,/Paciente original/);assert.match(html,/Clínica original/);assert.doesNotMatch(html,/Paciente nuevo|Clínica nueva|example.invalid/);
 assert.match(html,/polyline/);assert.match(html,/no contiene una firma electrónica certificada/);
 assert.equal(renderSignedActa(snapshot+'x',digest,trace,'2026-12-03T00:01:00Z','remote'),null);
});
test('pantalla móvil aislada: requiere código, revisión y confirmación',()=>{
 assert.match(actaPublicPage,/sandbox title="La versión exacta/);
 assert.match(actaPublicPage,/autocomplete="one-time-code"/);
 assert.match(actaPublicPage,/history.replaceState/);
 assert.match(actaPublicPage,/accepted:true/);
 assert.match(actaPublicCsp,/frame-ancestors 'none'/);
 assert.match(actaPublicCsp,/script-src 'sha256-/);
});

test('el piloto habilita solo las empresas configuradas y nunca habilita todas por defecto',()=>{
 const a='11111111-1111-4111-9111-111111111111', b='22222222-2222-4222-9222-222222222222';
 const env={NEXOSS_DENTAL_ACTA_SIGNING_ENABLED:'true',NEXOSS_DENTAL_ACTA_OTP_KEY:key};
 assert.equal(companySigningKey(a,env),null);
 assert.equal(companySigningKey(a,{...env,NEXOSS_DENTAL_ACTA_COMPANY_IDS:'invalid,'+a}),key);
 assert.equal(companySigningKey(b,{...env,NEXOSS_DENTAL_ACTA_COMPANY_IDS:a}),null);
});

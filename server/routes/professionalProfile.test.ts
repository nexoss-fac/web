import assert from 'node:assert/strict';
import test from 'node:test';
import type { NeonQueryFunction } from '@neondatabase/serverless';
import { professionalRegistryForWorkspace, projectProfessionalRegistry } from '../../src/domain/doctorProfessionalProfile.ts';
import { readProfessionalProfile, resolveClinicalIssuer, saveProfessionalProfile, validateProfessionalProfile } from './professionalProfile.ts';

type Sql = NeonQueryFunction<false, false>;
const profile = { fullName: 'Profesional de demostración', professionalTitle: 'Título ficticio', specialty: 'Especialidad ficticia', mpps: 'MPPS-001', cmeb: 'CMEB-002', cov: '' };
const identity = { companyId: 'empresa-ficticia', uid: 'medico-ficticio' };

function fakeSql(rows: unknown[], records: { query: string; params: unknown[] }[]): Sql {
  return (async (strings: TemplateStringsArray, ...params: unknown[]) => {
    records.push({ query: strings.join('?'), params });
    return rows;
  }) as unknown as Sql;
}

test('valida tipo y tamaño sin aceptar identificadores o roles del cliente', () => {
  assert.deepEqual(validateProfessionalProfile({ ...profile, mpps: '  MPPS-001  ' }), { ok: true, profile });
  for (const input of [null, [], { ...profile, fullName: '  ' }, { ...profile, professionalTitle: '' }, { ...profile, cmeb: 'a'.repeat(41) },
    { ...profile, fullName: 'name\0invalid' }, { ...profile, uid: 'otro-médico' }, { ...profile, companyId: 'otra-empresa' },
    { ...profile, role: 'doctor' }, { ...profile, specialty: 34 }]) {
    const result = validateProfessionalProfile(input);
    assert.equal(result.ok, false);
  }
});

test('vincula lectura y escritura a empresa + usuario autenticados y no devuelve esos identificadores', async () => {
  const queries: { query: string; params: unknown[] }[] = [];
  const sql = fakeSql([profile], queries);
  assert.deepEqual(await readProfessionalProfile(sql, identity), profile);
  assert.deepEqual(await saveProfessionalProfile(sql, identity, profile, 'cmeb'), profile);
  assert.match(queries[0].query, /WHERE company_id = \? AND user_id = \?/);
  assert.deepEqual(queries[0].params, ['empresa-ficticia', 'medico-ficticio']);
  assert.match(queries[1].query, /ON CONFLICT \(company_id, user_id\) DO UPDATE/);
  assert.deepEqual(queries[1].params, ['empresa-ficticia', 'medico-ficticio', ...Object.values(profile), 'cmeb', 'cmeb']);
  assert.doesNotMatch(queries[1].query.split('RETURNING')[1], /company_id|user_id/);
});

test('un documento nuevo del médico usa solo su perfil completo y no el nombre enviado', async () => {
  const records: { query: string; params: unknown[] }[] = [];
  const issuer = await resolveClinicalIssuer(fakeSql([profile], records), { ...identity, role: 'doctor' }, 'Nombre ajeno');
  assert.deepEqual(issuer, { name: profile.fullName, professionalTitle: profile.professionalTitle, specialty: profile.specialty, mpps: profile.mpps, cmeb: profile.cmeb, cov: null });
  assert.deepEqual(records[0].params, Object.values(identity));
  assert.equal(await resolveClinicalIssuer(fakeSql([], []), { ...identity, role: 'doctor' }, profile.fullName), null);
  assert.equal(await resolveClinicalIssuer(fakeSql([{ ...profile, professionalTitle: '' }], []), { ...identity, role: 'doctor' }, profile.fullName), null);
});

test('la operación manual de administración no adjudica credenciales a un tercero', async () => {
  const queries: { query: string; params: unknown[] }[] = [];
  const sql = fakeSql([profile], queries);
  assert.deepEqual(await resolveClinicalIssuer(sql, { ...identity, role: 'admin' }, 'Profesional indicado'), {
    name: 'Profesional indicado', professionalTitle: null, specialty: null, mpps: null, cmeb: null, cov: null,
  });
  assert.equal(await resolveClinicalIssuer(sql, { ...identity, role: 'owner' }, ''), null);
  assert.equal(queries.length, 0);
});


test('guarda con nombre y título y permite completar los datos opcionales después', async () => {
  const {fullName, professionalTitle}=profile;
  const expected={fullName,professionalTitle,specialty:'',mpps:'',cmeb:'',cov:''};
  assert.deepEqual(validateProfessionalProfile({fullName,professionalTitle,mpps:'  '}),{ok:true,profile:expected});
  const queries: { query: string; params: unknown[] }[] = [];
  assert.deepEqual(await saveProfessionalProfile(fakeSql([expected], queries), identity, expected, 'cmeb'), expected);
  assert.deepEqual(queries[0].params, [...Object.values(identity),...Object.values(expected), 'cmeb', 'cmeb']);
  assert.deepEqual(await resolveClinicalIssuer(fakeSql([{...expected,mpps:profile.mpps}], []), {...identity,role:'doctor'}, 'No usar'), {
    name:fullName,professionalTitle,specialty:null,mpps:profile.mpps,cmeb:null,cov:null,
  });
});

test('separa COV odontológico de CMEB médico y rechaza el campo incorrecto', async () => {
  const dental = { industryTemplate: 'health', healthSpecialty: 'dentistry' };
  const registry = professionalRegistryForWorkspace(dental.industryTemplate, dental.healthSpecialty);
  assert.equal(registry, 'cov');
  assert.equal(professionalRegistryForWorkspace('health', undefined), 'cmeb');
  assert.equal(professionalRegistryForWorkspace('retail', 'dentistry'), 'cmeb');
  assert.deepEqual(projectProfessionalRegistry(profile, registry), {...profile, cmeb: ''});
  assert.equal(validateProfessionalProfile(profile, registry).ok, false);
  assert.equal(validateProfessionalProfile({...profile, cmeb: '', cov: 'A'.repeat(41)}, registry).ok, false);
  assert.equal(validateProfessionalProfile({...profile, cov: 'COV-003'}, 'cmeb').ok, false);
  const oldDentalIssuer = await resolveClinicalIssuer(fakeSql([profile], []), {...identity, ...dental, role: 'doctor'}, 'No usar');
  assert.equal(oldDentalIssuer?.cmeb, null);
  assert.equal(oldDentalIssuer?.cov, null);
  const updated = {...profile, cov: 'COV-003'};
  const data = validateProfessionalProfile({...updated, cmeb: ''}, registry);
  assert.ok(data.ok);
  const queries: { query: string; params: unknown[] }[] = [];
  assert.deepEqual(await saveProfessionalProfile(fakeSql([updated], queries), identity, data.profile, registry), updated);
  assert.match(queries[0].query, /ELSE health_professional_profiles.cmeb END/);
  assert.deepEqual(queries[0].params, [...Object.values(identity), profile.fullName, profile.professionalTitle, profile.specialty, profile.mpps, '', 'COV-003', 'cov', 'cov']);
  const dentalIssuer = await resolveClinicalIssuer(fakeSql([updated], []), {...identity, ...dental, role: 'doctor'}, 'No usar');
  const medicalIssuer = await resolveClinicalIssuer(fakeSql([updated], []), {...identity, industryTemplate: 'health', role: 'doctor'}, 'No usar');
  assert.equal(dentalIssuer?.cov, 'COV-003');
  assert.equal(dentalIssuer?.cmeb, null);
  assert.equal(medicalIssuer?.cmeb, 'CMEB-002');
  assert.equal(medicalIssuer?.cov, null);
});

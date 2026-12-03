import { hasDentalOwnerClinicalGrant } from './clinicalProfessionalAccess.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { NeonQueryFunction } from '@neondatabase/serverless';
import { readProfessionalProfile, resolveClinicalIssuer, saveProfessionalProfile, validateProfessionalProfile } from './professionalProfile.ts';

type Sql = NeonQueryFunction<false, false>;
const profile = { fullName: 'Profesional de demostración', professionalTitle: 'Título ficticio', specialty: 'Especialidad ficticia', mpps: 'MPPS-001', cmeb: 'CMEB-002' };
const identity = { companyId: 'empresa-ficticia', uid: 'medico-ficticio' };

function fakeSql(rows: unknown[], records: { query: string; params: unknown[] }[]): Sql {
  return (async (strings: TemplateStringsArray, ...params: unknown[]) => {
    records.push({ query: strings.join('?'), params });
    return rows;
  }) as unknown as Sql;
}

test('valida los cinco datos profesionales sin aceptar identificadores o roles del cliente', () => {
  assert.deepEqual(validateProfessionalProfile({ ...profile, mpps: '  MPPS-001  ' }), { ok: true, profile });
  for (const input of [null, [], { ...profile, mpps: '' }, { ...profile, cmeb: 'a'.repeat(41) },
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
  assert.deepEqual(await saveProfessionalProfile(sql, identity, profile), profile);
  assert.match(queries[0].query, /WHERE company_id = \? AND user_id = \?/);
  assert.deepEqual(queries[0].params, ['empresa-ficticia', 'medico-ficticio']);
  assert.match(queries[1].query, /ON CONFLICT \(company_id, user_id\) DO UPDATE/);
  assert.deepEqual(queries[1].params, ['empresa-ficticia', 'medico-ficticio', ...Object.values(profile)]);
  assert.doesNotMatch(queries[1].query.split('RETURNING')[1], /company_id|user_id/);
});

test('un documento nuevo del médico usa solo su perfil completo y no el nombre enviado', async () => {
  const records: { query: string; params: unknown[] }[] = [];
  const issuer = await resolveClinicalIssuer(fakeSql([profile], records), { ...identity, role: 'doctor' }, 'Nombre ajeno');
  assert.deepEqual(issuer, { name: profile.fullName, professionalTitle: profile.professionalTitle, specialty: profile.specialty, mpps: profile.mpps, cmeb: profile.cmeb });
  assert.deepEqual(records[0].params, Object.values(identity));
  assert.equal(await resolveClinicalIssuer(fakeSql([], []), { ...identity, role: 'doctor' }, profile.fullName), null);
  assert.equal(await resolveClinicalIssuer(fakeSql([{ ...profile, cmeb: '' }], []), { ...identity, role: 'doctor' }, profile.fullName), null);
});

test('la operación manual de administración no adjudica credenciales a un tercero', async () => {
  const queries: { query: string; params: unknown[] }[] = [];
  const sql = fakeSql([profile], queries);
  assert.deepEqual(await resolveClinicalIssuer(sql, { ...identity, role: 'admin' }, 'Profesional indicado'), {
    name: 'Profesional indicado', professionalTitle: null, specialty: null, mpps: null, cmeb: null,
  });
  assert.equal(await resolveClinicalIssuer(sql, { ...identity, role: 'owner' }, ''), null);
  assert.equal(queries.length, 0);
});

const dentalOwner = {
  companyId: '00000000-1111-4222-8333-000000000001', uid: 'verified-auth-subject',
  platformUserId: '00000000-1111-4222-8333-000000000010',
  role: 'owner', industryTemplate: 'health', healthSpecialty: 'dentistry',
};
const grant = dentalOwner.companyId + ':' + dentalOwner.platformUserId;

test('la facultad clínica se limita a la propietaria verificada de esa clínica odontológica', () => {
  assert.equal(hasDentalOwnerClinicalGrant(dentalOwner, grant), true);
  assert.equal(hasDentalOwnerClinicalGrant(dentalOwner, ''), false);
  assert.equal(hasDentalOwnerClinicalGrant(dentalOwner, grant + ',' + grant), false);
  for (const change of [
    { role: 'admin' }, { role: 'cashier' }, { role: 'collector' },
    { companyId: '00000000-1111-4222-8333-000000000002' },
    { platformUserId: '00000000-1111-4222-8333-000000000011' },
    { platformUserId: undefined }, { industryTemplate: 'footwear' }, { healthSpecialty: undefined },
  ]) assert.equal(hasDentalOwnerClinicalGrant({ ...dentalOwner, ...change }, grant), false);
  assert.equal(dentalOwner.role, 'owner');
});

test('el permiso adicional usa solo el perfil propio, incluso si el formulario envía otro profesional', async () => {
  const key = 'NEXOSS_DENTAL_OWNER_CLINICAL_GRANT';
  const old = process.env[key];
  process.env[key] = grant;
  try {
    const queries: { query: string; params: unknown[] }[] = [];
    const author = await resolveClinicalIssuer(fakeSql([profile], queries), dentalOwner, 'Identidad ajena');
    assert.equal(author?.name, profile.fullName);
    assert.deepEqual(queries[0].params, [dentalOwner.companyId, dentalOwner.uid]);
    assert.equal(await resolveClinicalIssuer(fakeSql([], []), dentalOwner, 'Identidad ajena'), null);
  } finally {
    if (old === undefined) delete process.env[key]; else process.env[key] = old;
  }
});

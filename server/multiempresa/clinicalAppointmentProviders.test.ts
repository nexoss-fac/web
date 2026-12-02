import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clinicalAppointmentTimeZone, listClinicalAppointmentProviders, listLocalClinicalAppointmentMembers,
  listPostgresClinicalAppointmentMembers, resolveClinicalAppointmentProvider,
} from './clinicalAppointmentProviders.ts';

type Pool = Parameters<typeof listPostgresClinicalAppointmentMembers>[0];
type Sql = Parameters<typeof listClinicalAppointmentProviders>[0];

test('control-plane lookup pins company, limits active doctor memberships, and never selects email', async () => {
  const queries: { sql: string; values: unknown[] }[] = [];
  let released = false;
  const pool = { connect: async () => ({
    query: async (sql: string, values: unknown[]) => {
      queries.push({ sql, values });
      return { rows: [{ country_code: 'VE ', id: 'one', auth_subject: 'firebase-one', display_name: 'Profesional Uno', email: 'secret@example.invalid' }] };
    },
    release() { released = true; },
  }) } as unknown as Pool;
  const actual = await listPostgresClinicalAppointmentMembers(pool, 'company-one');
  assert.deepEqual(actual, { countryCode: 'VE', members: [{ id: 'one', uid: 'firebase-one', displayName: 'Profesional Uno' }] });
  assert.deepEqual(queries[0]?.values, ['company-one']);
  assert.match(queries[0]?.sql, /m\.company_id = c\.id AND m\.role = 'doctor' AND m\.status = 'active'/);
  assert.match(queries[0]?.sql, /u\.status = 'active'/);
  assert.match(queries[0]?.sql, /WHERE c\.id = \$1 AND c\.status = 'active'/);
  assert.doesNotMatch(queries[0]?.sql, /email/i);
  assert.equal(released, true);
  assert.equal(clinicalAppointmentTimeZone(actual.countryCode), 'America/Caracas');
  assert.equal(clinicalAppointmentTimeZone('US'), undefined);
});

test('local demo excludes inactive/non-doctor memberships and scopes each clinic', () => {
  const state = {
    companies: [{ id: 'clinic', status: 'active', countryCode: 'VE' }, { id: 'other', status: 'active', countryCode: 'US' }],
    users: [
      { id: 'first', subject: 'one', provider: 'firebase', displayName: 'Profesional Uno', email: 'nocopy@example.invalid' },
      { id: 'second', subject: 'two', provider: 'firebase', displayName: 'Profesional Dos' },
      { id: 'third', subject: 'three', provider: 'firebase', displayName: 'Profesional Tres' },
    ],
    memberships: [
      { companyId: 'clinic', userId: 'first', role: 'doctor', status: 'active' },
      { companyId: 'clinic', userId: 'second', role: 'doctor', status: 'revoked' },
      { companyId: 'clinic', userId: 'third', role: 'owner', status: 'active' },
      { companyId: 'other', userId: 'third', role: 'doctor', status: 'active' },
    ],
  } as Parameters<typeof listLocalClinicalAppointmentMembers>[0];
  assert.deepEqual(listLocalClinicalAppointmentMembers(state, 'clinic'), {
    countryCode: 'VE', members: [{ id: 'first', uid: 'one', displayName: 'Profesional Uno' }],
  });
  assert.deepEqual(listLocalClinicalAppointmentMembers(state, 'missing'), { countryCode: null, members: [] });
});

test('merges only by explicit identity, takes current name, and rejects stale/forged selections', async () => {
  const members = [
    { id: 'member-a', uid: 'firebase-a', displayName: 'Nombre de cuenta A' },
    { id: 'member-b', uid: 'firebase-b', displayName: 'Nombre de cuenta B' },
    { id: 'member-c', uid: 'firebase-c', displayName: 'secret@example.invalid' },
  ];
  const queries: unknown[][] = [];
  const sql = (async (parts: TemplateStringsArray,...args:unknown[]) => {
    if (parts.join(' ').includes('health_professional_profiles')) {
      queries.push(args);
      return [{ user_id: 'firebase-a', full_name: 'Profesional Uno', specialty: 'General', mpps: 'private' }];
    }
    const query = parts.join(' ');
    assert.match(query, /role = 'doctor' AND active IS TRUE/);
    return [
      { id: 'old-a', user_id: 'firebase-a', full_name: 'Nombre antiguo', specialty: '' },
      { id: 'old-b', user_id: 'member-b', full_name: 'Profesional Dos', specialty: 'Perfil' },
      { id: 'old-revoked', user_id: 'revoked', full_name: 'Nombre revocado', specialty: '' },
      { id: 'standalone', user_id: null, full_name: 'Profesional Uno', specialty: 'Independiente' },
      { id: 'accidental', user_id: null, full_name: 'nocopy@example.invalid', specialty: '' },
    ];
  }) as unknown as Sql;
  const actual = await listClinicalAppointmentProviders(sql, 'clinic', members);
  assert.deepEqual(queries, [['clinic', ['firebase-a', 'firebase-b', 'firebase-c']]]);
  assert.deepEqual(actual, [
    { id: 'member:member-b', name: 'Profesional Dos', specialty: 'Perfil' },
    { id: 'directory:standalone', name: 'Profesional Uno', specialty: 'Independiente' },
    { id: 'member:member-a', name: 'Profesional Uno', specialty: 'General' },
  ]);
  assert.equal(resolveClinicalAppointmentProvider(actual, 'directory:old-revoked'), null);
  assert.equal(resolveClinicalAppointmentProvider(actual, 'member:foreign'), null);
  assert.equal(resolveClinicalAppointmentProvider(actual, {id:'member:member-a'}), null);
  assert.equal(resolveClinicalAppointmentProvider(actual, ' directory:standalone '), null);
  assert.deepEqual(resolveClinicalAppointmentProvider(actual, 'member:member-a'), actual[2]);
  assert.doesNotMatch(JSON.stringify(actual), /(?:example\.invalid|firebase-|mpps)/);
});

const pgliteModule = process.env.DENTAL_ODONTOGRAM_PGLITE_MODULE;
test('read-only PostgreSQL fixture returns only named active doctors of the authenticated clinic', {skip: !pgliteModule}, async () => {
  const { PGlite } = await import(pgliteModule!);
  const db = new PGlite();
  const pool = { connect: async () => ({ query: (query: string, values: unknown[]) => db.query(query, values), release(){} }) } as unknown as Pool;
  const sql = (async (parts:TemplateStringsArray, ...args:unknown[]) => (await db.query(parts.map((part,i)=>part+(i<args.length?'$'+(i+1):'')).join(''),args)).rows) as unknown as Sql;
  try {
    await db.exec(`
      CREATE TABLE platform_companies (id text PRIMARY KEY, country_code char(2), status text);
      CREATE TABLE platform_users (id text PRIMARY KEY, auth_subject text, display_name text, status text, auth_provider text, email text);
      CREATE TABLE company_memberships (company_id text, user_id text, role text, status text);
      INSERT INTO platform_companies VALUES ('clinic','VE','active'),('other','US','active'),('empty','VE','active'),('closed','VE','suspended');
      INSERT INTO platform_users VALUES ('good','uid-a','Profesional Uno','active','firebase','secret@example.invalid'),
        ('revoked','uid-b','Revocada','active','firebase',''),('inactive','uid-c','Inactiva','disabled','firebase',''),
        ('foreign','uid-d','Otra clínica','active','firebase',''),('admin','uid-e','Administrador','active','firebase','');
      INSERT INTO company_memberships VALUES ('clinic','good','doctor','active'),('clinic','revoked','doctor','revoked'),
        ('clinic','inactive','doctor','active'),('other','foreign','doctor','active'),('clinic','admin','admin','active');
      CREATE TABLE health_professional_profiles (company_id text,user_id text,full_name text,specialty text);
      INSERT INTO health_professional_profiles VALUES ('clinic','uid-a','Perfil actual','Odontología'),('other','uid-a','No debe cruzar','');
      CREATE TABLE health_providers (id text,user_id text,full_name text,specialty text,active boolean,role text);
      INSERT INTO health_providers VALUES ('unlinked',NULL,'Directorio activo','',TRUE,'doctor'),('linked','uid-a','Nombre anterior','',TRUE,'doctor'),
        ('revoked','uid-b','No debe salir','',TRUE,'doctor'),('disabled',NULL,'Inactivo','',FALSE,'doctor'),('nurse',NULL,'No doctor','',TRUE,'nurse');
    `);
    const clinic = await listPostgresClinicalAppointmentMembers(pool,'clinic');
    assert.deepEqual(clinic, {countryCode:'VE',members:[{id:'good',uid:'uid-a',displayName:'Profesional Uno'}]});
    assert.deepEqual(await listPostgresClinicalAppointmentMembers(pool,'empty'), {countryCode:'VE',members:[]});
    assert.deepEqual(await listPostgresClinicalAppointmentMembers(pool,'closed'), {countryCode:null,members:[]});
    assert.deepEqual(await listClinicalAppointmentProviders(sql,'clinic',clinic.members), [
      {id:'directory:unlinked',name:'Directorio activo'},
      {id:'member:good',name:'Perfil actual',specialty:'Odontología'},
    ]);
  } finally { await db.close(); }
});

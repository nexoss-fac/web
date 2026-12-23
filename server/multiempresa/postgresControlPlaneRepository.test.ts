import test from 'node:test';
import assert from 'node:assert/strict';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { PostgresControlPlaneRepository, type ControlPlanePool } from './postgresControlPlaneRepository.ts';

type RecordedQuery = { text: string; values: unknown[] };

function mockPool(run: (text: string, values: unknown[]) => QueryResult<QueryResultRow>): ControlPlanePool & { queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = [];
  const client = {
    async query(text: string, values: unknown[] = []) {
      queries.push({ text, values });
      return run(text, values);
    },
    release() {},
  };
  return {
    queries,
    async connect() { return client as unknown as PoolClient; },
    async end() {},
  } as ControlPlanePool & { queries: RecordedQuery[] };
}

function result(rows: QueryResultRow[] = [], rowCount = rows.length): QueryResult<QueryResultRow> {
  return { rows, rowCount, command: '', oid: 0, fields: [] };
}

test('la consulta de membresía enlaza identidad, proveedor y empresa solicitada en servidor', async () => {
  const pool = mockPool((text, values) => {
    assert.match(text, /u\.auth_provider = \$1 AND u\.auth_subject = \$2/);
    assert.match(text, /c\.id = \$3 AND m\.status = 'active'/);
    const allowed = values[0] === 'firebase' && values[1] === 'uid-company-a' && values[2] === 'company-a';
    return result(allowed ? [{
      user_id: 'platform-user-a', company_id: 'company-a', slug: 'empresa-a', company_status: 'active',
      membership_status: 'active', role: 'owner', secret_reference: 'secrets/a',
      connection_status: 'ready', modules: ['pos', 'inventory'], workspace: { industryTemplate: 'footwear' },
    }] : []);
  });
  const repository = new PostgresControlPlaneRepository(pool);

  assert.equal(await repository.findMembership({ provider: 'firebase', subject: 'uid-company-a' }, 'company-a') !== null, true);
  assert.equal(await repository.findMembership({ provider: 'firebase', subject: 'uid-company-a' }, 'company-b'), null);
  assert.equal(await repository.findMembership({ provider: 'firebase', subject: 'uid-company-b' }, 'company-a'), null);
  assert.deepEqual(pool.queries.map((query) => query.values), [
    ['firebase', 'uid-company-a', 'company-a'],
    ['firebase', 'uid-company-a', 'company-b'],
    ['firebase', 'uid-company-b', 'company-a'],
  ]);
});

test('la revocación de invitación siempre está limitada a su empresa y a owner/admin', async () => {
  const pool = mockPool((text, values) => {
    if (text.includes('UPDATE company_invitations')) {
      assert.match(text, /i\.id = \$1 AND i\.company_id = \$2/);
      assert.match(text, /m\.company_id = i\.company_id AND m\.status = 'active' AND m\.role IN \('owner', 'admin'\)/);
      assert.deepEqual(values, ['invite-a', 'company-a', 'uid-a']);
      return result([{ company_id: 'company-a' }]);
    }
    if (text.includes('SELECT id FROM platform_users')) return result([{ id: 'user-a' }]);
    return result();
  });
  const repository = new PostgresControlPlaneRepository(pool);

  assert.equal(await repository.revokeInvitation('company-a', 'invite-a', 'uid-a'), true);
  const update = pool.queries.find((query) => query.text.includes('UPDATE company_invitations'));
  assert.ok(update);
  assert.deepEqual(update.values, ['invite-a', 'company-a', 'uid-a']);
});

test('un usuario sin membresía no puede crear invitaciones para una empresa', async () => {
  const pool = mockPool((text) => {
    if (text === 'BEGIN' || text === 'ROLLBACK' || text === 'COMMIT') return result();
    if (text.includes('SELECT u.id AS user_id, p.max_users')) {
      assert.match(text, /m\.user_id = u\.id AND m\.company_id = \$2/);
      assert.match(text, /m\.status = 'active' AND m\.role IN \('owner', 'admin'\)/);
      return result();
    }
    throw new Error(`Unexpected query in denied invitation test: ${text}`);
  });
  const repository = new PostgresControlPlaneRepository(pool);

  assert.equal(await repository.createInvitation('company-b', 'intruder@example.invalid', 'cashier', { uid: 'uid-company-a' }), null);
  assert.equal(pool.queries.length, 3);
  assert.equal(pool.queries[0].text, 'BEGIN');
  assert.match(pool.queries[1].text, /m\.user_id = u\.id AND m\.company_id = \$2/);
  assert.equal(pool.queries[2].text, 'COMMIT');
});

test('no permite invitar a un correo que ya pertenece activamente a la empresa', async () => {
  const pool = mockPool((text) => {
    if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return result();
    if (text.includes('SELECT u.id AS user_id, p.max_users')) return result([{ user_id: 'owner-user', max_users: 4 }]);
    if (text.includes('UPDATE company_invitations SET status =')) return result();
    if (text.includes('::text AS count')) return result([{ count: '1' }]);
    if (text.includes('SELECT 1 FROM platform_users u')) return result([{ '?column?': 1 }]);
    throw new Error(`Unexpected query in duplicate membership test: ${text}`);
  });
  const repository = new PostgresControlPlaneRepository(pool);

  const outcome = await repository.createInvitation('company-a', 'member@example.invalid', 'cashier', { uid: 'owner-uid' });
  assert.deepEqual(outcome, { error: 'Ese correo ya pertenece a un miembro activo de esta empresa.' });
  assert.equal(pool.queries.some((query) => query.text.includes('INSERT INTO company_invitations')), false);
});

test('la invitación médica se crea para el administrador de Salud y no escribe en comercios', async () => {
  for (const industry of ['health', 'footwear']) {
    const pool = mockPool((text, values) => {
      if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) return result();
      if (text.includes('SELECT u.id AS user_id, p.max_users')) {
        assert.deepEqual(values, ['owner-fixture', 'tenant-fixture']);
        return result([{ user_id: 'platform-fixture', max_users: 4, workspace: { industryTemplate: industry } }]);
      }
      if (text.includes('UPDATE company_invitations SET status =')) return result();
      if (text.includes('::text AS count')) return result([{ count: '1' }]);
      if (text.includes('SELECT 1 FROM platform_users u')) return result();
      if (text.includes('INSERT INTO company_invitations')) {
        assert.equal(values[3], 'doctor');
        return result([{ expires_at: new Date('2026-12-10T00:00:00Z') }]);
      }
      return result();
    });
    const repository = new PostgresControlPlaneRepository(pool);
    const created = await repository.createInvitation('tenant-fixture', 'medico@example.invalid', 'doctor', { uid: 'owner-fixture' });
    assert.equal(pool.queries.some(query => query.text.includes('INSERT INTO company_invitations')), industry === 'health');
    if (industry === 'health') assert.ok(created && 'id' in created);
    else assert.deepEqual(created, { error: 'El rol médico solo puede asignarse a empresas del sector Salud.' });
  }
});

test('la identidad de factura lee el RIF real y usa solo la empresa solicitada', async () => {
  const pool = mockPool((sql, values) => {
    assert.match(sql, /SELECT legal_name, trade_name, rif, address/);
    assert.match(sql, /FROM platform_companies WHERE id = \$1 LIMIT 1/);
    assert.doesNotMatch(sql, /tax_id/);
    return values[0] === 'company-a' ? result([{
      legal_name: 'Empresa de prueba', trade_name: 'Marca de prueba', rif: 'J-00000000-0',
      address: 'Dirección de prueba', phone: '', email: '', logo_url: '', workspace: {},
    }]) : result();
  });
  const repository = new PostgresControlPlaneRepository(pool);
  assert.equal((await repository.getCompanyIdentity('company-a'))?.taxId, 'J-00000000-0');
  assert.equal(await repository.getCompanyIdentity('company-b'), null);
  assert.deepEqual(pool.queries.map((query) => query.values), [['company-a'], ['company-b']]);
});

test('un cupo extra de Salud permite otro médico con el plan lleno, no otro rol', async () => {
  for (const [industry, role, allowed] of [['health', 'doctor', true], ['health', 'cashier', false], ['footwear', 'doctor', false]] as const) {
    const pool = mockPool((text, values) => {
      if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) return result();
      if (text.includes('SELECT u.id AS user_id, p.max_users')) return result([{ user_id: 'owner-fixture', max_users: 3, workspace: { industryTemplate: industry, clinicalExtraDoctorSeats: 2 } }]);
      if (text.includes('UPDATE company_invitations SET status')) return result();
      if (text.includes('doctor_count')) return result([{ count: '5', doctor_count: '3' }]);
      if (text.includes('SELECT 1 FROM platform_users u')) return result();
      if (text.includes('INSERT INTO company_invitations')) return result([{ expires_at: new Date('2027-01-10T00:00:00Z') }]);
      return result();
    });
    const repository = new PostgresControlPlaneRepository(pool);
    const response = await repository.createInvitation('clinic-fixture', 'new@example.invalid', role, { uid: 'owner-fixture' });
    // With 5 used and 3 doctors, both extra places are already allocated.
    assert.equal(pool.queries.some(q => q.text.includes('INSERT INTO company_invitations')), false);
    assert.ok(response && 'error' in response);
    const poolWithOneLeft = mockPool((text) => {
      if (text.includes('SELECT u.id AS user_id, p.max_users')) return result([{ user_id: 'owner-fixture', max_users: 3, workspace: { industryTemplate: industry, clinicalExtraDoctorSeats: 2 } }]);
      if (text.includes('doctor_count')) return result([{ count: '4', doctor_count: '1' }]);
      if (text.includes('INSERT INTO company_invitations')) return result([{ expires_at: new Date('2027-01-10T00:00:00Z') }]);
      return result();
    });
    const second = await new PostgresControlPlaneRepository(poolWithOneLeft).createInvitation('clinic-fixture', 'new@example.invalid', role, { uid: 'owner-fixture' });
    assert.equal(Boolean(second && 'id' in second), allowed);
  }
});

test('los cupos clínicos se guardan y auditan solo en la empresa Salud solicitada', async () => {
  for (const [industry, seats, expected] of [['health', 30, true], ['footwear', 30, false], ['health', -1, false]] as const) {
    const pool = mockPool((text, values) => {
      if (text.includes('SELECT onboarding_step')) return result([{ onboarding_step: 5, workspace: { industryTemplate: industry } }]);
      if (text.includes("jsonb_build_object('clinicalExtraDoctorSeats'")) assert.deepEqual(values, ['clinic-a', seats]);
      return result();
    });
    const repository = new PostgresControlPlaneRepository(pool);
    assert.equal(await repository.updateCompanyByAdmin('clinic-a', 'platform-admin', { clinicalExtraDoctorSeats: seats }), expected);
    assert.equal(pool.queries.some(q => q.text.includes("jsonb_build_object('clinicalExtraDoctorSeats'")), expected);
  }
});

test('provisión interna verifica primero propietario de la empresa, namespace y cupos', async () => {
  let provisioned = 0;
  for (const mode of ['denied','namespace','quota','duplicate','valid'] as const) {
    const pool = mockPool((sql, values) => {
      if (sql.includes('SELECT p.max_users, c.workspace')) {
        assert.match(sql, /m\.company_id = \$2 AND m\.status = 'active' AND m\.role = 'owner'/);
        assert.match(sql, /FOR UPDATE OF c/);
        assert.deepEqual(values,['owner-a','company-a']);
        return result(mode==='denied' ? [] : [{max_users:3,workspace:{},activity:'commerce',slug:'makd-shop-a',trade_name:mode==='namespace'?'Otro comercio':'MAKD Shop',legal_name:'MAKD Comercio'}]);
      }
      if (sql.includes('AS doctor_count')) return result([{count:mode==='quota'?'3':'1',doctor_count:'0'}]);
      if (sql.includes('SELECT 1 FROM platform_users WHERE lower(email)')) return result(mode==='duplicate'?[{exists:1}]:[]);
      if (sql.includes('INSERT INTO platform_users')) {
        assert.match(String(values[1]), /^nx-internal-/); assert.equal(values[2],'caja1@makdshop.nexoss.invalid');
        return result([{id:'new-cashier'}]);
      }
      if (sql.includes('INSERT INTO company_memberships')) {assert.match(sql, /'cashier','active'/);assert.deepEqual(values,['company-a','new-cashier']);}
      return result();
    });
    const repo = new PostgresControlPlaneRepository(pool);
    const out = await repo.createInternalCashier('company-a','owner-a','Caja1@makdshop.com',async ({uid,email,username}) => {
      provisioned++;
      assert.match(uid,/^nx-internal-/); assert.equal(email,'caja1@makdshop.nexoss.invalid'); assert.equal(username,'caja1@makdshop');
    });
    if (mode==='denied') assert.equal(out,null);
    else if(mode==='valid') assert.ok(out && 'userId' in out);
    else assert.ok(out && 'error' in out);
  }
  assert.equal(provisioned,1);
});

test('restablecimiento interno está limitado al dueño, empresa y cajero activo', async () => {
  let resets=0;
  for (const matches of [false,true]) {
    const pool=mockPool((sql,values)=>{
      if(sql.includes('SELECT target.auth_subject')) {
        assert.match(sql,/owner\.company_id = \$2 AND owner\.role = 'owner'/);
        assert.match(sql,/m\.user_id = \$3 AND m\.role = 'cashier' AND m\.status = 'active'/);
        assert.match(sql,/target\.auth_subject LIKE 'nx-internal-%'/);
        assert.deepEqual(values,['owner-a','company-a','cashier-a']);
        return result(matches?[{auth_subject:'nx-internal-test'}]:[]);
      }
      return result();
    });
    assert.equal(await new PostgresControlPlaneRepository(pool).resetInternalCashierPassword('company-a','owner-a','cashier-a',async uid=>{assert.equal(uid,'nx-internal-test');resets++;}),matches);
  }
  assert.equal(resets,1);
});

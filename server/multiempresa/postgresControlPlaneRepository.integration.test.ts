import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PostgresControlPlaneRepository } from './postgresControlPlaneRepository.ts';

const connectionString = process.env.CONTROL_PLANE_TEST_DATABASE_URL?.trim();

test('PostgreSQL rejects cross-company reads, onboarding writes, invites and revocations', { skip: !connectionString }, async () => {
  const adminPool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5_000 });
  const schema = `cp_test_${randomUUID().replace(/-/g, '')}`;
  let scopedPool: Pool | undefined;
  let repository: PostgresControlPlaneRepository | undefined;
  try {
    await adminPool.query(`CREATE SCHEMA "${schema}"`);
    scopedPool = new Pool({
      connectionString,
      max: 2,
      connectionTimeoutMillis: 5_000,
      options: `-c search_path=${schema}`,
    });
    await scopedPool.query(fs.readFileSync(new URL('../../db/migrations/control-plane/001_control_plane.sql', import.meta.url), 'utf8'));
    await scopedPool.query(fs.readFileSync(new URL('../../db/migrations/control-plane/002_current_platform_model.sql', import.meta.url), 'utf8'));
    await scopedPool.query(fs.readFileSync(new URL('../../db/migrations/control-plane/024_collector_permissions.sql', import.meta.url), 'utf8'));
    await scopedPool.query(
      `INSERT INTO platform_plans
         (id, name, billing_interval, max_users, max_products, max_branches, max_warehouses, modules)
       VALUES ('trial', 'Prueba', 'month', 3, 500, 1, 1, '["pos","inventory"]'::jsonb)`,
    );

    repository = new PostgresControlPlaneRepository(scopedPool);
    const companyA = await repository.createCompany(
      { legalName: 'Empresa integración A', address: 'A', phone: '111', activity: 'Pruebas', countryCode: 'VE' },
      { uid: 'integration-user-a', email: 'a@example.invalid', emailVerified: true },
    );
    const companyB = await repository.createCompany(
      { legalName: 'Empresa integración B', address: 'B', phone: '222', activity: 'Pruebas', countryCode: 'VE' },
      { uid: 'integration-user-b', email: 'b@example.invalid', emailVerified: true },
    );

    assert.ok(await repository.findMembership({ provider: 'firebase', subject: 'integration-user-a' }, companyA.id));
    assert.equal(await repository.findMembership({ provider: 'firebase', subject: 'integration-user-a' }, companyB.id), null);
    assert.equal(await repository.getOnboarding('integration-user-a', companyB.id), null);

    const deniedStep = await repository.saveOnboardingStep(
      { uid: 'integration-user-a', email: 'a@example.invalid' },
      companyB.id,
      2,
      { countryCode: 'XX', currency: 'EUR' },
    );
    assert.equal(deniedStep, null);
    const before = await scopedPool.query(`SELECT fiscal FROM platform_companies WHERE id = $1`, [companyB.id]);
    assert.deepEqual(before.rows[0].fiscal, {});

    const ownInvite = await repository.createInvitation(companyA.id, 'collaborator@example.invalid', 'cashier', { uid: 'integration-user-a' });
    assert.ok(ownInvite && 'id' in ownInvite);
    assert.equal(await repository.createInvitation(companyB.id, 'attacker@example.invalid', 'cashier', { uid: 'integration-user-a' }), null);
    assert.equal(await repository.revokeInvitation(companyA.id, ownInvite!.id, 'integration-user-b'), false);
    assert.equal(await repository.revokeInvitation(companyB.id, ownInvite!.id, 'integration-user-a'), false);

    // Fixtures only: an active company accepts owner-created staff without email.
    await scopedPool.query(`UPDATE platform_companies SET status = 'active' WHERE id = ANY($1::uuid[])`, [[companyA.id,companyB.id]]);
    const requestedProcesses = { cashea: true, bdvVerification: true, binancePayRequested: true };
    assert.equal(await repository.updatePaymentProcesses(companyB.id,'integration-user-a',requestedProcesses),false);
    assert.equal(await repository.updatePaymentProcesses(companyA.id,'integration-user-a',requestedProcesses),true);
    const prefA = await repository.findMembership({ provider:'firebase', subject:'integration-user-a' }, companyA.id);
    const prefB = await repository.findMembership({ provider:'firebase', subject:'integration-user-b' }, companyB.id);
    assert.deepEqual(prefA?.paymentProcesses, requestedProcesses);
    assert.equal(prefA?.bdvVerificationAvailable,false); // synthetic new company never inherits global BDV
    assert.deepEqual(prefB?.paymentProcesses,{cashea:false,bdvVerification:false,binancePayRequested:false});

    const fakeFirebase = new Map<string, string>();
    const provision = async (input: { uid: string; email: string; username: string }) => {
      assert.equal(fakeFirebase.has(input.uid),false); fakeFirebase.set(input.uid,input.email);
    };
    assert.equal(await repository.createInternalCashier(companyB.id,'integration-user-a','caja1@empresaintegracionb',provision),null);
    const mismatched = await repository.createInternalCashier(companyA.id,'integration-user-a','caja1@empresaintegracionb',provision);
    assert.ok(mismatched && 'error' in mismatched);
    const staff=await repository.createInternalCashier(companyA.id,'integration-user-a','caja1@empresaintegraciona.com',provision);
    assert.ok(staff && 'userId' in staff);
    if(!staff || !('userId' in staff)) throw new Error('fixture staff failed');
    assert.equal(fakeFirebase.size,1);
    assert.equal(fakeFirebase.get(staff.uid),'caja1@empresaintegraciona.nexoss.invalid');
    assert.equal((await repository.findMembership({provider:'firebase',subject:staff.uid},companyA.id))?.role,'cashier');
    assert.equal(await repository.findMembership({provider:'firebase',subject:staff.uid},companyB.id),null);
    const list=await repository.listForIdentity({uid:staff.uid,email:fakeFirebase.get(staff.uid),emailVerified:false});
    assert.deepEqual(list.companies.map(c=>c.id),[companyA.id]);
    assert.equal(list.managedInvitations.length,0);
    assert.equal((await repository.listForIdentity({uid:'integration-user-a'})).managedMembers.find(m=>m.userId===staff.userId)?.internalUsername,staff.username);
    const quota=await repository.createInternalCashier(companyA.id,'integration-user-a','caja2@empresaintegraciona',provision);
    assert.ok(quota && 'error' in quota); // owner's seat, pending invite, internal cashier
    assert.equal(fakeFirebase.size,1);
    assert.equal(await repository.updateMembershipRole(companyA.id,staff.userId,'admin','integration-user-a'),false);
    let resetCount=0;
    const reset=async(uid:string)=>{assert.equal(uid,staff.uid);resetCount++;};
    assert.equal(await repository.resetInternalCashierPassword(companyA.id,'integration-user-b',staff.userId,reset),false);
    assert.equal(await repository.resetInternalCashierPassword(companyB.id,'integration-user-b',staff.userId,reset),false);
    assert.equal(await repository.resetInternalCashierPassword(companyA.id,'integration-user-a',staff.userId,reset),true);
    assert.equal(resetCount,1);
    assert.equal(await repository.revokeMembership(companyA.id,staff.userId,'integration-user-a'),true);
    assert.equal(await repository.findMembership({provider:'firebase',subject:staff.uid},companyA.id),null);
    assert.equal(await repository.resetInternalCashierPassword(companyA.id,'integration-user-a',staff.userId,reset),false);

  } finally {
    if (repository) await repository.close();
    else if (scopedPool) await scopedPool.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await adminPool.end();
  }
});

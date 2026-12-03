import assert from 'node:assert/strict';
import test from 'node:test';
import { companyRoleDisplay } from './companyRoleDisplay.ts';

test('clinic professionals never use an administrator label and missing roles fail neutral', () => {
  assert.deepEqual(companyRoleDisplay('doctor'), { label: 'Médico', badge: 'Médico', initials: 'MD', elevated: false });
  assert.equal(companyRoleDisplay(undefined).badge, 'Sin confirmar');
  assert.equal(companyRoleDisplay('invalid').elevated, false);
});
test('tenant managers and cashiers retain their own distinct labels', () => {
  assert.equal(companyRoleDisplay('admin').badge, 'Admin');
  assert.equal(companyRoleDisplay('owner').badge, 'Propietario');
  assert.equal(companyRoleDisplay('cashier').badge, 'Caja');
  assert.equal(companyRoleDisplay('cashier').elevated, false);
});

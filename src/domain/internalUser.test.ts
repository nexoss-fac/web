import test from 'node:test';
import assert from 'node:assert/strict';
import { internalLoginAddress, internalUsernameFromAddress, normalizeInternalNamespace, normalizeInternalUsername, isInternalUser, validInternalPassword } from './internalUser.ts';

test('normaliza el alias de caja con o sin .com sin generar correos externos', () => {
  assert.equal(normalizeInternalUsername(' Caja1@MAKDSHOP.com '), 'caja1@makdshop');
  assert.equal(internalLoginAddress('caja1@makdshop'), 'caja1@makdshop.nexoss.invalid');
  assert.equal(internalUsernameFromAddress('caja1@makdshop.nexoss.invalid'), 'caja1@makdshop');
  assert.equal(normalizeInternalNamespace('MAKD Shop'), 'makdshop');
});
test('no admite más de un @, dominios arbitrarios ni alias reservados como entrada', () => {
  for (const value of ['caja1@otra.com.ve', 'caja1@a@makdshop', 'caja1@makdshop.nexoss.invalid', 'caja1@', 'caja1@<script>']) assert.equal(internalLoginAddress(value), null);
  assert.equal(isInternalUser({uid:'public',email:'caja1@makdshop.nexoss.invalid'}), false);
  assert.equal(isInternalUser({uid:'nx-internal-a',email:'admin@gmail.com'}), false);
});
test('contraseña privada de mínimo 12 caracteres', () => {
  assert.equal(validInternalPassword('123456'), false);
  assert.equal(validInternalPassword('            '), false);
  assert.equal(validInternalPassword('Ejemplo-Prueba-328!'), true);
  assert.equal(validInternalPassword('x'.repeat(129)), false);
});

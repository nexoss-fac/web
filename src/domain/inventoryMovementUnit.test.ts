import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryMovementUnit } from './inventoryMovementUnit.ts';

test('a bulk material shows its actual inventory unit', () => {
  assert.equal(inventoryMovementUnit('Gramo (g)', 97), 'g');
  assert.equal(inventoryMovementUnit('gr', 0), 'g');
  assert.equal(inventoryMovementUnit('LITROS', 75.2), 'L');
  assert.equal(inventoryMovementUnit('Paquete', 1), 'paquete');
  assert.equal(inventoryMovementUnit('Paquete', -2), 'paquetes');
});

test('a product size is not treated as a unit conversion', () => {
  for (const label of ['150 g', '900 g', '1 kg', '1k', 'Única', '37', undefined]) {
    assert.equal(inventoryMovementUnit(label, 54), 'unidades');
  }
  assert.equal(inventoryMovementUnit('Unidad (vaso de 150 g)', 1), 'unidad');
});

test('footwear still displays pairs', () => {
  assert.equal(inventoryMovementUnit('42', 1, true), 'par');
  assert.equal(inventoryMovementUnit('42', 97, true), 'pares');
});

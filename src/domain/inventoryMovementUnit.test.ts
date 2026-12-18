import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryMovementUnit, parseInventoryMovementAmount, supportsFractionalInventoryMovement } from './inventoryMovementUnit.ts';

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

test('Fitgurt water adjustment preserves exactly 76.1 L and leaves 0.2 L after consumption', () => {
  for(const value of ['76.1', '76,1']){
    const delta = parseInventoryMovementAmount(value, supportsFractionalInventoryMovement('LITROS'));
    assert.equal(delta, 76.1);
    const stockAfterEntry = Number((0.2 + delta!).toFixed(4));
    assert.equal(stockAfterEntry, 76.3);
    assert.equal(Number((stockAfterEntry - delta!).toFixed(4)), 0.2);
  }
});

test('measured inputs allow four decimals, and invalid inputs are rejected without truncation', () => {
  for(const label of ['kg', 'Gramo (g)', 'mL', 'LITROS']) assert.equal(supportsFractionalInventoryMovement(label), true);
  assert.equal(parseInventoryMovementAmount('0,0001', true), 0.0001);
  for(const text of ['0.00001','0','-1','1e2','76.1.1','1,000.2','', '1000000000'])
    assert.equal(parseInventoryMovementAmount(text, true), null);
});

test('packages, boxes, variants and footwear remain whole-count stock', () => {
  for(const [label,footwear] of [['Paquete',false],['Caja',false],['1 kg',false],['Litros',true]] as const){
    assert.equal(supportsFractionalInventoryMovement(label, footwear), false);
    assert.equal(parseInventoryMovementAmount('76,1', false), null);
    assert.equal(parseInventoryMovementAmount('21', false), 21);
  }
});

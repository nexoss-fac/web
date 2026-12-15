import test from 'node:test';
import assert from 'node:assert/strict';
import { countsTowardsSaleRevenue, sumDailySaleRevenue } from './saleRevenue.ts';

test('reported and daily revenue excludes annulled sales without removing historical rows', () => {
  const history = [
    {estado:'completada',fecha:'2026-12-15T12:00:00-04:00',total_usd:45},
    {estado:'anulada',fecha:'2026-12-15T13:00:00-04:00',total_usd:300},
    {estado:'modificada',fecha:'2026-12-15',total_usd:20},
    {fecha:'2026-12-15',total_usd:'12.50'},
  ];
  assert.equal(sumDailySaleRevenue(history, '2026-12-15'),77.5);
  assert.equal(history.filter(countsTowardsSaleRevenue).length,3);
  assert.equal(history.length,4);
  assert.equal(history[1].estado,'anulada');
});

test('uses the Caracas business day instead of the UTC date', () => {
  const sales=[
    {fecha:'2026-12-16T03:59:59.000Z',total_usd:25},
    {fecha:'2026-12-16T04:00:00.000Z',total_usd:70},
    {fecha:'',total_usd:500},
    {fecha:'2026-12-15',total_usd:'Infinity'},
  ];
  assert.equal(sumDailySaleRevenue(sales,'2026-12-15'),25);
  assert.equal(sumDailySaleRevenue(sales,'2026-12-16'),70);
});

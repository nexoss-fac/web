import test from 'node:test';
import assert from 'node:assert/strict';
import { descendingFootwearTags, orderFootwearCatalog } from './footwearDisplayOrder.ts';

test('size tags follow actual catalog sizes and sort decimals numerically',()=>{
  const sizes=[' 33 ','48','40','45,5','45.75','48','Única','','EU 46'];
  assert.deepEqual(descendingFootwearTags(sizes.map(talla=>({talla}))),['48','EU 46','45.75','45,5','40','33','Única']);
});

test('each footwear type has descending sizes without changing other products or source data',()=>{
  const input=[
    { id:'b39',categoria:'Calzado',tipo:'Botas',talla:'39' },
    { id:'r40',categoria:'Zapatos',tipo:'Running',talla:'40' },
    { id:'hat',categoria:'Gorras',tipo:'Gorras',talla:'XL' },
    { id:'b45',categoria:'Calzado',tipo:'botas',talla:'45' },
    { id:'r44',categoria:'Calzado',tipo:'running',talla:'44' },
    { id:'bUnknown',categoria:'Calzado',tipo:'Botas',talla:'' },
  ];
  assert.deepEqual(orderFootwearCatalog(input).map(p=>p.id),['b45','b39','hat','bUnknown','r44','r40']);
  assert.deepEqual(input.map(p=>p.id),['b39','r40','hat','b45','r44','bUnknown']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { groupFootwearModels, availableScannedFootwearSizes, descendingFootwearTags, orderFootwearCatalog } from './footwearDisplayOrder.ts';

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

function shoe(id: string, talla: string, overrides = {}) {
  return {
    id, talla, nombre: 'Nike Downshifter', marca: 'Nike', modelo: 'Downshifter 13',
    color: 'Negro', tipo: 'Running', categoria: 'Calzado', genero: 'Unisex',
    activo: true, stock: 1, es_original: true, clasificacion_inventario: 'Mercancía',
    ...overrides,
  };
}

test('a scanned shoe shows stocked sizes of the same model and color, even if the scanned size is out', () => {
  const scanned = shoe('40', '40', { stock: 0 });
  const products = [
    scanned,
    shoe('42', '42', { marca: '  NIKE ', modelo: 'downshifter   13', color: 'NEGRO' }),
    shoe('44', '44', { nombre: 'Downshifter Negro' }),
    shoe('other-gen', '46', { modelo: 'Downshifter 12' }),
    shoe('unknown-model', '49', { modelo: 'Otro' }),
    shoe('other-color', '45', { color: 'Blanco' }),
    shoe('other-gender', '47', { genero: 'Dama' }),
    shoe('replica', '48', { es_original: false }),
    shoe('stockless', '43', { stock: 0 }),
    shoe('inactive', '41', { activo: false }),
    shoe('raw', '45', { clasificacion_inventario: 'Materia prima' }),
    shoe('other-category', '50', { categoria: 'Accesorios' }),
  ];
  assert.deepEqual(availableScannedFootwearSizes(scanned, products).map(row => row.id), ['44', '42']);
  assert.equal(products[0], scanned);
});

test('legacy size entries may use a distinctive exact name but not generic, missing or ambiguous identity', () => {
  const scanned = shoe('40', '40', { modelo: undefined });
  const legacy = shoe('42', '42', { modelo: undefined });
  const newer = shoe('44', '44');
  assert.deepEqual(availableScannedFootwearSizes(scanned, [scanned, newer, legacy]).map(row => row.id),
    ['44', '42', '40']);
  const ambiguous = shoe('43', '43', { modelo: 'Downshifter 12' });
  assert.deepEqual(availableScannedFootwearSizes(scanned, [scanned, newer, ambiguous, legacy]).map(row => row.id), ['40']);
  assert.deepEqual(
    availableScannedFootwearSizes(scanned, [scanned, newer, { ...ambiguous, stock: 0 }, legacy]).map(row => row.id),
    ['40'],
    'a sold-out reference still makes a legacy name ambiguous',
  );
  const generic = shoe('g40', '40', { modelo: undefined, nombre: 'Nike Deportivo' });
  const otherGeneric = { ...generic, id: 'g42', talla: '42' };
  assert.deepEqual(availableScannedFootwearSizes(generic, [generic, otherGeneric]).map(row => row.id), ['g40']);
  const noColor = { ...scanned, color: '' };
  assert.deepEqual(availableScannedFootwearSizes(noColor, [noColor, { ...legacy, color: '' }]).map(row => row.id), ['40']);
});

test('a single available variant remains an explicit selection and a sold-out model returns no rows', () => {
  const scanned = shoe('40', '40');
  assert.deepEqual(availableScannedFootwearSizes(scanned, [scanned]), [scanned]);
  const out = { ...scanned, stock: 0 };
  assert.deepEqual(availableScannedFootwearSizes(out, [out]), []);
});

test('model cards group existing SKUs across colors and order numeric and fractional sizes', () => {
  const item = (id: string, talla: string, extra = {}) => ({
    id, talla, nombre: 'Nike Downshifter', marca: 'Nike', modelo: 'DR100', color: 'Negro',
    tipo: 'Running', categoria: 'Calzado', activo: true, stock: 1, ...extra
  });
  const catalog = [
    item('40', '40'), item('other', '45', { modelo: 'DR200' }),
    item('44', '44', { color: 'Blanco' }), item('decimal', '42,5'),
    item('fake', '43', { es_original: false }),
    item('hat', 'Única', { categoria: 'Gorras' }),
    item('41', '41', { stock: 0 }),
  ];
  const groups = groupFootwearModels(catalog);
  assert.deepEqual(groups.map(group => group.variants.map(p => p.id)),
    [['44', 'decimal', '41', '40'], ['other'], ['fake'], ['hat']]);
  assert.equal(groups[0].variants[2].stock, 0);
  assert.equal(groups[0].variants[0], catalog[2]);
  assert.deepEqual(catalog.map(p => p.id), ['40', 'other', '44', 'decimal', 'fake', 'hat', '41']);
});

test('legacy catalog rows join an unambiguous model but filters do not hide reference conflicts', () => {
  const base = { nombre: 'Nike Downshifter', marca: 'Nike', color: 'Negro', tipo: 'Running', activo: true, stock: 1 };
  const legacy = { ...base, id: 'legacy', talla: '44' };
  const explicit = { ...base, id: 'explicit', talla: '42', modelo: 'DR100' };
  assert.deepEqual(groupFootwearModels([explicit, legacy]).map(g => g.variants.map(p => p.id)), [['legacy', 'explicit']]);
  const conflict = { ...explicit, id: 'out-of-stock', stock: 0, modelo: 'DR200' };
  assert.deepEqual(groupFootwearModels([explicit, legacy], [explicit, legacy, conflict]).map(g => g.variants.map(p => p.id)), [['explicit'], ['legacy']]);
  const generic = { ...legacy, id: 'generic', nombre: 'Zapato deportivo Nike' };
  assert.equal(groupFootwearModels([generic, { ...generic, id: 'other-generic' }]).length, 2);
});

test('purchase cards separate 9060 colorways without splitting their sizes', () => {
  const base = { marca: 'New Balance', modelo: '9060', es_original: false };
  const cream = [40, 41, 42, 43, 44].map(size => shoe('cream-' + size, String(size), {
    ...base, nombre: 'Estilo New Balance 9060 Rain Cloud gris crema (réplica)', color: 'Gris con crema',
  }));
  const black = [40, 41, 42, 43, 44].map(size => shoe('black-' + size, String(size), {
    ...base, nombre: 'Estilo New Balance 9060 Triple Black (réplica)', color: 'Negro',
  }));
  const catalog = [...cream, ...black];
  const groups = groupFootwearModels(catalog, catalog, { splitByColor: true });
  assert.deepEqual(groups.map(g => g.representative.color), ['Gris con crema', 'Negro']);
  assert.deepEqual(groups.map(g => g.variants.map(v => v.talla)), [
    ['44', '43', '42', '41', '40'], ['44', '43', '42', '41', '40'],
  ]);
  assert.deepEqual(groups.map(g => new Set(g.variants.map(v => v.color)).size), [1, 1]);
  assert.equal(groupFootwearModels(catalog).length, 1, 'other views keep their grouping');
});

test('purchase cards do not combine unspecified colors or associate a legacy row with the wrong color', () => {
  const legacy = shoe('legacy', '40', { modelo: undefined });
  const black = shoe('black', '42');
  const white = shoe('white', '42', { color: 'Blanco' });
  const noColor1 = shoe('unknown-1', '41', { color: '' });
  const noColor2 = shoe('unknown-2', '43', { color: 'Sin color' });
  const catalog = [legacy, black, white, noColor1, noColor2];
  const groups = groupFootwearModels(catalog, catalog, { splitByColor: true });
  assert.deepEqual(groups.map(g => g.variants.map(v => v.id)), [['black', 'legacy'], ['white'], ['unknown-1'], ['unknown-2']]);
});

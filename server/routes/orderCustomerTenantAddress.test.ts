import test from 'node:test';
import assert from 'node:assert/strict';
import {enrichOrderCustomerFromTenant,type OrderCustomerTenantSql} from './orderCustomerTenantAddress.ts';
import {emptyOrderCustomer, selectOrderCustomer} from '../../src/domain/orderCustomerDraft.ts';

const customer={id:'fixture',document:'J-12345678-9',name:'Supermercado de prueba',phone:'',address:''};
const sqlFor=(fn:(query:string)=>any[]):OrderCustomerTenantSql=>async(query,...values)=>{
  if (values.length) assert.deepEqual(values,['J123456789']);
  return fn(query.join('?'));
};
const tables={has_contacts:true,has_sales:true,has_branches:true};

test('loads tenant address and exposes saved branches without guessing the delivery destination',async()=>{
  const details=await enrichOrderCustomerFromTenant(sqlFor(q=>{
    if(q.includes('to_regclass'))return [tables];
    if(q.includes('nexoss_shelf_branches'))return [{id:'branch-1',name:'Sucursal',address:'Dirección de entrega'}];
    if(q.includes('business_contacts'))return [{address:'Dirección fiscal de prueba'}];
    throw Error('unexpected invoice lookup');
  }),customer);
  const draft=selectOrderCustomer(emptyOrderCustomer,details);
  assert.equal(draft.address,'Dirección fiscal de prueba');
  assert.equal(draft.branchAddress,'');
  assert.equal(draft.branches?.[0].address,'Dirección de entrega');
});

test('uses an unambiguous valid invoice billing address only when the directory has none',async()=>{
  const result=await enrichOrderCustomerFromTenant(sqlFor(q=>{
    if(q.includes('to_regclass'))return [{...tables,has_branches:false}];
    if(q.includes('business_contacts'))return [];
    assert.match(q,/NOT IN \('anulada','cancelada'\)/);
    assert.match(q,/cliente_rif/);
    return [{address:'Dirección de factura'}];
  }),customer);
  assert.equal(result.address,'Dirección de factura');
});

test('does not guess when saved addresses conflict',async()=>{
  const result=await enrichOrderCustomerFromTenant(sqlFor(q=>{
    if(q.includes('to_regclass'))return [{...tables,has_branches:false}];
    assert.match(q,/business_contacts/);
    return [{address:'A'},{address:'B'}];
  }),customer);
  assert.equal(result.address,'');
});

test('keeps the existing directory address and never matches by name alone',async()=>{
  const existing={...customer,address:'Dirección guardada'};
  assert.deepEqual(await enrichOrderCustomerFromTenant(sqlFor(q=>{
    assert.match(q,/to_regclass/);
    return [{...tables,has_branches:false}];
  }),existing),existing);
  const missing={...customer,document:''};
  assert.deepEqual(await enrichOrderCustomerFromTenant(sqlFor(()=>{throw Error('no query allowed');}),missing),missing);
});

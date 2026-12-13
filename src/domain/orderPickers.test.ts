import test from 'node:test';
import assert from 'node:assert/strict';
import { editOrderCustomerIdentity, emptyOrderCustomer, orderCustomerLookupKey, selectOrderCustomer } from './orderCustomerDraft.ts';
import { addOrderProduct, orderQuantity, parseManualOrderLines, productOrderLabel } from './orderProducts.ts';

test('selecting and changing a customer does not conflate fiscal and shipping addresses',()=>{
  const first = selectOrderCustomer({...emptyOrderCustomer,branch:'Incorrecta',branchAddress:'Anterior'},
    {id:'first',name:'Cliente primero',document:'J-1',phone:'000',address:'Dirección fiscal'});
  assert.equal(first.address,'Dirección fiscal');
  assert.equal(first.branchAddress,'');
  const edit=editOrderCustomerIdentity({...first, branch:'Suc 2', branchAddress:'Otra sede'},'name','Segundo');
  assert.equal(edit.name,'Segundo');
  assert.equal(edit.document,'');
  assert.equal(edit.phone,'');
  assert.equal(edit.address,'');
  assert.equal(edit.branchAddress,'');
  assert.equal(orderCustomerLookupKey('a'),null);
  assert.equal(orderCustomerLookupKey('   Santo  '),'Santo');
});

test('different package sizes stay separate; repeated item combines quantity',()=>{
  const one={id:'1',name:'Yogur 1 kg',sku:'YOG-KG',presentation:'1 kg'};
  const mini={id:'2',name:'Yogur',sku:'YOG-150',presentation:'150 g'};
  assert.equal(productOrderLabel(one),'Yogur 1 kg · YOG-KG');
  assert.equal(productOrderLabel(mini),'Yogur · 150 g · YOG-150');
  const lines=addOrderProduct(addOrderProduct([],mini,2)!,one,1)!;
  assert.deepEqual(addOrderProduct(lines,mini,3)?.map(p=>[p.id,p.quantity]),[['2',5],['1',1]]);
  assert.equal(addOrderProduct(lines,mini,'0'),null);
  assert.equal(addOrderProduct(lines,mini,'100000'),null);
  assert.equal(orderQuantity('1.5'),null);
  assert.deepEqual(parseManualOrderLines('Yogur x 12\nOtro'),[{name:'Yogur',quantity:12},{name:'Otro',quantity:1}]);
  assert.deepEqual(parseManualOrderLines('Yogur x 0'),[null]);
});

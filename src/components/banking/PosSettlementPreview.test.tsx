import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PosSettlementPreview } from './PosSettlementPreview';
import { MAKD_CREDIT_COMPANY_ID } from '../../domain/makdCreditCompany';
const props={companyId:MAKD_CREDIT_COMPANY_ID,role:'admin',industry:'footwear',sales:[],movements:[]};
test('pantalla de conciliación muestra formulario y no contiene aplicar/contabilizar',()=>{
  const html=renderToStaticMarkup(<PosSettlementPreview {...props}/>);
  assert.match(html,/Conciliación de lotes POS/);
  assert.match(html,/Comprobar lote/);
  assert.match(html,/No guarda ni contabiliza/);
  assert.doesNotMatch(html,/>(Guardar|Aplicar|Contabilizar)<\/button>/);
});
test('no aparece en otra empresa, cajero o industria',()=>{
  for(const override of [{companyId:'otra'},{role:'cashier'},{industry:'health'}]) assert.equal(renderToStaticMarkup(<PosSettlementPreview {...props} {...override}/>),'');
});

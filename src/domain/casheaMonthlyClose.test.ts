import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCloseDeposit, readBncCredits, readMonthlyClose } from './casheaMonthlyClose.ts';

function example(): unknown[][] {
  return [
    ['01/11/2026 – 30/11/2026', 'Cashea debe pagarte'],
    ['Compensación del 01/11/2026 - 30/11/2026'],
    ['', 'Total de cuotas que faltan en tu banco', 232.68],
    ['Total de cuotas que faltan en tu banco (sección 1)', 232.68],
    ['Total a descontar por servicios tecnológicos (sección 2)', -91.04],
    ['Total a descontar por errores (sección 3)', 0],
    ['Total a descontar por ajustes (sección 4)', -15.01],
    ['Compensación final que Cashea paga a COMERCIO DE PRUEBA', 126.63],
  ];
}
test('reconcilia el reporte mensual en centavos y conserva su período', ()=>{
  assert.deepEqual(readMonthlyClose(example()), {period:'2026-11',receivable:232.68,serviceNet:-91.04,incidents:0,adjustments:-15.01,settlement:126.63});
});
test('rechaza diferencias, importes faltantes, renglones duplicados y períodos incompletos',()=>{
  const mismatch=example(); mismatch[7][1]=126.62;
  assert.throws(()=>readMonthlyClose(mismatch),/no cuadra/);
  assert.throws(()=>readMonthlyClose(example().slice(0,-1)),/inequívoco/);
  assert.throws(()=>readMonthlyClose([...example(),example()[6]]),/inequívoco/);
  assert.throws(()=>readMonthlyClose(example().map(r=>r.map(c=>typeof c==='string'?c.replaceAll('30/11/2026','29/11/2026'):c))),/mes completo/);
});
test('busca depósito en diciembre solo cuando coinciden banco, referencia, fecha, tipo y bolívares',()=>{
  const close=readMonthlyClose(example());
  const original={id:'sintetico',fecha:'2026-12-07',referencia:'DEMOBNC',monto_bs:118570.23,banco:'BNC',tipo:'credito_ingreso'};
  const fields={reference:'DEMOBNC',date:'2026-12-07',rate:936.3518,bank:'BNC'};
  const rejected=[{...original,referencia:'OTRO'},{...original,fecha:'2026-12-06'},{...original,monto_bs:118570.24},{...original,tipo:'debito_egreso'},{...original,banco:'Otro banco'}];
  assert.deepEqual(findCloseDeposit([...rejected,original],close,fields),{amount:118570.23,matches:[original]});
  assert.equal(findCloseDeposit([original,{...original,id:'duplicado'}],close,fields).matches.length,2);
  assert.deepEqual(findCloseDeposit([original],{...close,settlement:-1},fields),{amount:null,matches:[]});
});
test('lee créditos BNC sin transformar las referencias de texto ni sumar débitos',()=>{
  const rows=readBncCredits([
    ['Extracto de prueba'],['Fecha','Referencia','Débito','Crédito'],
    ['07/12/2026','000123','','Bs 118.570,23'],
    ['07/12/2026','000124','118570.23',''],
  ]);
  assert.equal(rows.length,1);
  assert.deepEqual(rows[0],{id:'extracto-0',banco:'BNC (extracto local)',tipo:'credito_ingreso',fecha:'2026-12-07',referencia:'000123',monto_bs:118570.23});
  assert.throws(()=>readBncCredits([['Fecha','Descripción','Saldo']]),/Fecha, Referencia y Crédito/);
});

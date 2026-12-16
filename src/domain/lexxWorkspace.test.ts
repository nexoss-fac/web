import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {NavigationTab} from '../components/Navbar';
import {allowsLexxWorkspace} from './lexxWorkspace.ts';

test('Lexx no se muestra en Salud ni Facturación de Recepción',()=>{
 assert.equal(allowsLexxWorkspace('health'),false);
 assert.equal(allowsLexxWorkspace('clinicBilling'),false);
});
test('Lexx conserva sus accesos en las secciones comerciales y de administración',()=>{
 const tabs:Record<Exclude<NavigationTab,'health'|'clinicBilling'>,true>={
  pos:true, inventory:true, admin:true, collections:true, reports:true, expenses:true, credit:true,
  layaways:true, cash:true, conciliacion:true, contabilidad:true, inventoryReport:true,
  fiscal:true, production:true, firmaContable:true, shelfVisits:true,
 };
 for(const tab of Object.keys(tabs) as NavigationTab[])assert.equal(allowsLexxWorkspace(tab),true,tab);
});

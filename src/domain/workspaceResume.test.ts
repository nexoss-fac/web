import test from 'node:test';
import assert from 'node:assert/strict';
import type { NavigationTab } from '../components/Navbar';
import { COMPANY_INDUSTRIES } from './companyIndustries.ts';
import { clearWorkspaceResume, readWorkspaceResume, rememberWorkspace, workspaceStartTab } from './workspaceResume.ts';

const baseModules: NavigationTab[] = ['pos','inventory','inventoryReport','cash','expenses','reports','conciliacion','contabilidad','fiscal','admin','credit','layaways','firmaContable','collections'];

test('restores all authorized sections of each industry without opening sector-only sections elsewhere', () => {
  for (const industry of Object.keys(COMPANY_INDUSTRIES).filter(key=>key!=='health')) {
    for (const tab of baseModules) assert.equal(workspaceStartTab(industry,'owner','Empresa QA','admin',tab),tab);
    const manufacturing=industry==='food_manufacturing'||industry==='manufacturing';
    assert.equal(workspaceStartTab(industry,'owner','Empresa QA','admin','production'),manufacturing?'production':'pos');
    assert.equal(workspaceStartTab(industry,'owner','Empresa QA','admin','clinicBilling'),'pos');
  }
  for (const tab of ['pos','health','clinicBilling','admin','contabilidad','fiscal','inventory','reports'] as NavigationTab[]) {
    assert.equal(workspaceStartTab('health','owner','Consultorio QA','admin',tab),tab);
  }
});

test('does not revive inaccessible tabs after a role or company profile change', () => {
  assert.equal(workspaceStartTab('health','cashier','Consultorio QA','admin','admin'),'clinicBilling');
  assert.equal(workspaceStartTab('health','doctor','Consultorio QA','admin','clinicBilling'),'health');
  assert.equal(workspaceStartTab('footwear','cashier','MAKD Shop','admin','credit'),'pos');
  assert.equal(workspaceStartTab('footwear','owner','MAKD Shop','admin','layaways'),'pos');
  assert.equal(workspaceStartTab('services','collector','Empresa QA','admin','cash'),'collections');
  assert.equal(workspaceStartTab('health','owner','Consultorio QA','admin','credit'),'health');
});

test('remembers a single navigation hint in the current browsing session, not another identity or a document', () => {
  const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  const data=new Map<string,string>();
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
    setItem:(k:string,v:string)=>data.set(k,v),getItem:(k:string)=>data.get(k)??null,removeItem:(k:string)=>data.delete(k),
  }});
  try {
    rememberWorkspace('u1','tenant-a','credit');
    assert.deepEqual(readWorkspaceResume('u1'),{uid:'u1',companyId:'tenant-a',tab:'credit'});
    assert.equal(readWorkspaceResume('u2'),null);
    rememberWorkspace('u1','tenant-b','inventory');
    assert.equal(readWorkspaceResume('u1')?.companyId,'tenant-b');
    assert.equal(readWorkspaceResume('u1')?.tab,'inventory');
    clearWorkspaceResume();
    assert.equal(readWorkspaceResume('u1'),null);
  } finally {
    if (previous) Object.defineProperty(globalThis,'sessionStorage',previous);
    else Reflect.deleteProperty(globalThis,'sessionStorage');
  }
});

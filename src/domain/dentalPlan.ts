import { clinicChargeLines, clinicCurrencies, clinicMinorUnits, type ClinicCurrency } from './clinicBilling.ts';
export const DENTAL_PLAN_LIMIT = 20;
export const dentalPlanStatuses = { proposed:'Propuesto', accepted:'Aceptado', deferred:'Diferido', completed:'Realizado' } as const;
export type PlanRow = { id:string; stage:number; zone:string; service:string; status:keyof typeof dentalPlanStatuses; price:string };
export type DentalPlan = { rows:PlanRow[]; currency:ClinicCurrency; validUntil:string; followUp:string; scope:string; clarification:string; signer:string; signerDocument:string; signerRelation:string };
export type PlanAuthor = {fullName:string;professionalTitle:string;specialty:string;mpps:string;cmeb?:string;cov?:string};
export type PlanVersion = {revision:number; plan:DentalPlan; author:PlanAuthor; saved_at:string};
export type Dispatch = {row_id:string;charge_id:string;created_at:string};
export const blankPlan = ():DentalPlan => ({rows:[],currency:'USD',validUntil:'',followUp:'',scope:'',clarification:'',signer:'',signerDocument:'',signerRelation:''});
export const planUuid = (v:unknown):v is string => typeof v==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
export const planRevision = (v:unknown):v is number => typeof v==='number' && Number.isInteger(v) && v>=0 && v<999999999;
function clean(v:unknown,max:number,multiline=false) {
  const pattern=multiline?/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\p{Cf}]/u:/[\p{Cc}\p{Cf}]/u;
  return typeof v==='string' && v.length<=max && !pattern.test(v)?v.trim():null;
}
function date(v:unknown) {
  if(v==='') return v;
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||v<'1900-01-01')return null;
  const d=new Date(v+'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10)===v ? v : null;
}
export function normalizeDentalPlan(input:unknown):DentalPlan|null {
  if(!input||typeof input!=='object')return null;
  const v=input as Record<string,unknown>;
  const currency=clinicCurrencies.find(c=>c===v.currency), validUntil=date(v.validUntil), followUp=date(v.followUp);
  const scope=clean(v.scope,1800,true), clarification=clean(v.clarification,1800,true), signer=clean(v.signer,180), signerDocument=clean(v.signerDocument,40), signerRelation=clean(v.signerRelation,90);
  if(!currency||validUntil===null||followUp===null||scope===null||clarification===null||signer===null||signerDocument===null||signerRelation===null||!Array.isArray(v.rows)||!v.rows.length||v.rows.length>DENTAL_PLAN_LIMIT)return null;
  const rows:PlanRow[]=[];
  for(const r of v.rows){
    if(!r||!planUuid(r.id)||rows.some(row=>row.id===r.id)||!Number.isInteger(r.stage)||r.stage<1||r.stage>99) return null;
    const zone=clean(r.zone,80), service=clean(r.service,120), price=clean(r.price,12);
    const status=(Object.keys(dentalPlanStatuses) as PlanRow['status'][]).find(s=>s===r.status);
    if(zone===null||!service||price===null||(price!==''&&price!=='0'&&clinicMinorUnits(price)===null)||!status)return null;
    rows.push({id:r.id,stage:r.stage,zone,service,price,status});
  }
  if(planTotal(rows)>999_999_999)return null;
  return {rows:rows.sort((a,b)=>a.stage-b.stage),currency,validUntil,followUp,scope,clarification,signer,signerDocument,signerRelation};
}
export const planTotal=(rows:PlanRow[])=>rows.reduce((total,r)=>total+(clinicMinorUnits(r.price)??0),0);
export function planCharge(plan:DentalPlan,ids:unknown,sent:Dispatch[],today:string){
  if(!Array.isArray(ids)||!ids.length||ids.length>DENTAL_PLAN_LIMIT||new Set(ids).size!==ids.length||!ids.every(planUuid)||!plan.validUntil||plan.validUntil<today)return null;
  const rows=ids.map(id=>plan.rows.find(r=>r.id===id&&r.status==='accepted'&&!sent.some(s=>s.row_id===id)));
  if(rows.some(r=>!r))return null;
  return clinicChargeLines(rows.map(r=>({service:r!.service,unitPrice:r!.price,quantity:1})));
}
export function keepsDispatched(previous:DentalPlan, next:DentalPlan, sent:Dispatch[]){
  return !sent.length||(previous.currency===next.currency&&sent.every(({row_id})=>{
    const a=previous.rows.find(r=>r.id===row_id), b=next.rows.find(r=>r.id===row_id);
    return !!a&&!!b&&a.service===b.service&&clinicMinorUnits(a.price)===clinicMinorUnits(b.price);
  }));
}
export const dentalPlanPath=(patientId:string)=>'/api/health/patients/'+encodeURIComponent(patientId)+'/dental-plan';
export const caracasDay=(d=new Date())=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);

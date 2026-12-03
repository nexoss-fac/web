import { buildDentalPlanActa,type PrintIdentity } from '../../src/components/health/dentalPlanPrint.ts';
import type { PlanVersion } from '../../src/domain/dentalPlan.ts';
import { actaHash,validateTrace } from './dentalActaSigningStore.ts';
const signatureStart='<section class="signature">';
const signatureEnd='</section>';
const policy='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">';
export function createActaSnapshot(version:PlanVersion,identity:PrintIdentity){
 const logo=identity.logo&&/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(identity.logo)?identity.logo:undefined;
 return buildDentalPlanActa(version,{...identity,logo})
  .replace('<head>','<head>'+policy)
  .replace('<button id="print-acta">Imprimir / guardar PDF</button>','')
  .replace('Plantilla para validación clínica · No es una factura','Acta de conocimiento · Firma electrónica no certificada · No es una factura');
}
export function renderSignedActa(html:unknown,digest:unknown,signature:unknown,when:unknown,mode:unknown){
 if(typeof html!=='string'||typeof digest!=='string'||actaHash(html)!==digest)return null;
 const points=validateTrace(signature);if(!points)return null;
 const date=new Date(String(when));
 if(!Number.isFinite(date.getTime())||(mode!=='clinic'&&mode!=='remote'))return null;
 const stamp=new Intl.DateTimeFormat('es-VE',{timeZone:'America/Caracas',dateStyle:'medium',timeStyle:'short'}).format(date);
 const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" width="230" height="90" role="img" aria-label="Firma manuscrita capturada"><g fill="none" stroke="#173444" stroke-width="8" stroke-linecap="round" stroke-linejoin="round">'+points.filter(x=>x.length>1).map(x=>'<polyline points="'+x.map(p=>p.join(',')).join(' ')+'"/>').join('')+'</g></svg>';
 const from=html.indexOf(signatureStart), to=html.indexOf(signatureEnd,from);
 if(from<0||to<0)return null;
 return html.slice(0,from)+'<section class="signature"><div>'+svg+'<br>Firma del paciente o representante<br>'+stamp+' (Venezuela)</div><div>Modalidad: '+(mode==='clinic'?'En clínica, habilitada por la odontóloga':'A distancia, con código remitido al correo registrado')+'<br>Este registro no contiene una firma electrónica certificada ni la firma de la odontóloga.</div></section>'+html.slice(to+signatureEnd.length);
}

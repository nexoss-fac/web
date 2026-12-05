import {companyDocumentLogoMarkup} from '../../domain/companyDocumentBrand.ts';
import {clinicMinorUnits,clinicMoney} from '../../domain/clinicBilling.ts';
import {dentalPlanStatuses,planTotal,type PlanVersion} from '../../domain/dentalPlan.ts';
export type PrintIdentity={companyName?:string;logo?:string;address?:string;patientName:string;historyNumber:string;document?:string};
const esc=(s:unknown)=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const labelDate=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)?s.split('-').reverse().join('/'):s;
export function buildDentalPlanActa(version:PlanVersion,info:PrintIdentity){
 const {plan,author}=version;
 const date=new Date(version.saved_at).toLocaleDateString('es-VE',{timeZone:'America/Caracas'});
 const rows=plan.rows.map(r=>'<tr><td>'+r.stage+'</td><td>'+esc(r.zone||'No indicada')+'</td><td>'+esc(r.service)+'</td><td>'+dentalPlanStatuses[r.status]+'</td><td>'+esc(!r.price?'Por definir':clinicMoney(clinicMinorUnits(r.price)??0,plan.currency))+'</td></tr>').join('');
 const identity=esc(plan.signer||info.patientName);
 const credentials=[author.mpps?.trim() ? 'MPPS: '+author.mpps.trim() : '', author.cov?.trim() ? 'COV: '+author.cov.trim() : '', author.cmeb?.trim() ? 'CMEB: '+author.cmeb.trim() : ''].filter(Boolean).join(' · ');
 const professional=[author.fullName,author.professionalTitle,author.specialty].map(value=>value?.trim()).filter(Boolean).join(' · ');
 return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Plan odontológico y acta de conocimiento</title>
 <style>@page{size:A4;margin:15mm}*{box-sizing:border-box}body{font:14px/1.45 system-ui,sans-serif;color:#152639;margin:20px}main{max-width:850px;margin:auto}h1{font-size:23px;margin:.25em 0}h2{font-size:16px;margin:1.1em 0 .45em}header{border-bottom:2px solid #0f766e;padding-bottom:10px}table{width:100%;border-collapse:collapse}thead{display:table-header-group}th,td{text-align:left;border:1px solid #a5b4bd;padding:6px;overflow-wrap:anywhere}td:last-child,th:last-child{text-align:right}tr,section.signature{break-inside:avoid}th{background:#e8f3f2}p{margin:.5em 0;overflow-wrap:anywhere;white-space:pre-wrap}.stamp{font-weight:bold;color:#365965}.signature{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:42px}.signature>div{border-top:1px solid;padding-top:6px}footer{margin-top:20px;font-size:12px}button{padding:8px 12px;margin-bottom:12px}@media print{button{display:none}body{margin:0}}</style></head>
 <body><main><button id="print-acta">Imprimir / guardar PDF</button><header>${companyDocumentLogoMarkup(info.logo)}<strong>${esc(info.companyName||'Clínica odontológica')}</strong><p>${esc(professional)}${credentials?'<br>'+esc(credentials):''}</p></header>
 <h1>Plan odontológico por etapas</h1><p><b>Paciente:</b> ${esc(info.patientName)} · <b>Historia:</b> ${esc(info.historyNumber)}${info.document?' · <b>Documento:</b> '+esc(info.document):''}</p><p><b>Referencia interna:</b> ${esc(info.historyNumber)} / V${version.revision} · ${esc(date)}</p>
 <table><thead><tr><th>Etapa</th><th>Pieza / zona</th><th>Procedimiento</th><th>Estado</th><th>Monto</th></tr></thead><tbody>${rows}</tbody></table>
 <p><strong>Total estimado de los ítems con precio (no es saldo a pagar):</strong> ${esc(clinicMoney(planTotal(plan.rows),plan.currency))}${plan.rows.some(r=>!r.price)?' · Hay ítems por cotizar.':''}</p>
 <p><strong>Vigente hasta:</strong> ${esc(labelDate(plan.validUntil)||'Por definir')} · <strong>Seguimiento:</strong> ${esc(labelDate(plan.followUp)||'Por acordar')}</p>
 ${plan.scope?'<p><b>Qué incluye y qué se cotiza aparte:</b> '+esc(plan.scope)+'</p>':''}
 <h2>Acta de conocimiento del plan y presupuesto</h2><p>Dejo constancia de que el profesional me explicó el plan propuesto, sus etapas y el presupuesto estimado. Pude hacer preguntas y pedir aclaraciones. Entiendo que cualquier cambio relevante en el plan o el costo se me informará antes de continuar.</p>
 <p><strong>Esta constancia no autoriza un procedimiento ni sustituye el consentimiento informado que corresponda.</strong></p>
 <p><b>Firmante:</b> ${identity} · <b>Documento:</b> ${esc(plan.signer?plan.signerDocument||'________________':info.document||'________________')} · <b>Vínculo:</b> ${esc(plan.signerRelation||(plan.signer?'________________':'Paciente'))}</p>
 <p><strong>Preguntas, aclaraciones o decisión:</strong> ${esc(plan.clarification||'________________________________________________________')}</p>
 <section class="signature"><div>Firma del paciente o representante<br>Fecha: __________________</div><div>Firma y sello: ${esc(author.fullName)}<br>Fecha: __________________</div></section>
 <footer><p class="stamp">Plantilla para validación clínica · No es una factura</p><p>${esc(info.address)}</p></footer></main></body></html>`;
}
export function openDentalPlanActa(version:PlanVersion,info:PrintIdentity){
 let win:Window|null=null;
 try{
  win=window.open('about:blank','_blank','popup,width=900,height=780');if(!win)return false;
  const w=win; w.opener=null;
  w.document.open();w.document.write(buildDentalPlanActa(version,info));w.document.close();
  const button=w.document.getElementById('print-acta');if(!button){w.close();return false}
  button.addEventListener('click',()=>w.print()); return true;
 }catch{win?.close();return false}
}

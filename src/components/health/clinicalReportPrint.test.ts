import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildClinicalReportPrintHtml,
  openClinicalReportPrint,
  type ClinicalReportPrintInput,
} from './clinicalReportPrint.ts';

const fixture = {
  companyName: 'Intermed Guayana',
  patientName: 'Persona de prueba',
  patientId: 'HC-FICTICIA',
  date: '02/12/2026',
  professional: 'Profesional de prueba',
  title: 'Informe ficticio',
  content: 'Primera línea.\nSegunda línea.',
} satisfies ClinicalReportPrintInput;

test('formats the report for A4 without putting the identification in the tab title', () => {
  const html = buildClinicalReportPrintHtml(fixture);
  assert.match(html, /<html lang="es">/);
  assert.match(html, /<title>Informe clínico<\/title>/);
  assert.match(html, /@page \{ size: A4;/);
  for (const value of Object.values(fixture)) assert.ok(html.includes(value));
  assert.match(html, /Firma y sello del profesional/);
  assert.match(html, /white-space: pre-wrap/);
  assert.doesNotMatch(html, /<script|\bsrc=|\bhref=|localStorage|sessionStorage/);
});

test('escapes all inserted fields and omits data beyond the patient-facing report', () => {
  const value = `<img src=x onerror="alert('demostración')"> &`;
  const html = buildClinicalReportPrintHtml({
    companyName: value,
    patientName: value,
    patientId: value,
    date: value,
    professional: value,
    title: value,
    content: value,
    ...{ internalNotes: 'NOTAS INTERNAS QUE NO DEBEN MOSTRARSE' },
  });
  const encoded = '&lt;img src=x onerror=&quot;alert(&#39;demostración&#39;)&quot;&gt; &amp;';
  assert.equal(html.split(encoded).length, 9);
  assert.ok(!html.includes(value));
  assert.ok(!html.includes('NOTAS INTERNAS QUE NO DEBEN MOSTRARSE'));
});

test('does not clip long clinical reports or discard hard line breaks', () => {
  const content = Array.from({ length: 300 }, (_, n) => `Línea ${n + 1}`).join('\n');
  const html = buildClinicalReportPrintHtml({ ...fixture, content });
  assert.ok(html.includes(content));
  assert.doesNotMatch(html, /overflow:\s*hidden|height:\s*297mm/);
});

test('returns false when the print popup is blocked', () => {
  const browser = { open: () => null } as unknown as Window;
  const denied = { open: () => { throw new Error('Popup blocked'); } } as unknown as Window;
  assert.equal(openClinicalReportPrint(fixture, browser), false);
  assert.equal(openClinicalReportPrint(fixture, denied), false);
});

test('opens a blank page without patient data in the URL and attaches a print button', () => {
  const trace: string[] = [];
  let onClick: (() => void) | undefined;
  const popup = {
    opener: 'initial',
    document: {
      open: () => trace.push('document-opened'),
      write: (html: string) => trace.push(html.includes('Persona de prueba') ? 'html-written' : 'invalid-html'),
      close: () => trace.push('document-closed'),
      querySelector: () => null,
      getElementById: (id: string) => id === 'print-report'
        ? { addEventListener: (_type: string, cb: () => void) => { onClick = cb; } }
        : null,
    },
    focus: () => trace.push('focused'),
    print: () => trace.push('print'),
  };
  const browser = { open: (url: string, target: string) => {
    assert.equal(url, 'about:blank');
    assert.equal(target, '_blank');
    return popup;
  } } as unknown as Window;
  assert.equal(openClinicalReportPrint(fixture, browser), true);
  assert.equal(popup.opener, null);
  onClick?.();
  assert.deepEqual(trace, ['document-opened', 'html-written', 'document-closed', 'focused', 'print']);
});

test('prints the active logo and escaped issuer credential snapshot', () => {
  const html = buildClinicalReportPrintHtml({ ...fixture,
    companyLogo: 'data:image/png;base64,AAAA',
    professionalTitle: 'Médico <ficticio>', professionalSpecialty: 'Especialidad de prueba',
    professionalMpps: 'MPPS-PRUEBA', professionalCmeb: 'CMEB-PRUEBA',
  });
  assert.match(html, /src="data:image\/png;base64,AAAA"/);
  for (const label of ['MPPS','CMEB','Especialidad','Médico &lt;ficticio&gt;', 'MPPS-PRUEBA', 'CMEB-PRUEBA']) assert.ok(html.includes(label));
  assert.doesNotMatch(html, /<ficticio>/);
  assert.doesNotMatch(buildClinicalReportPrintHtml({ ...fixture, companyLogo: 'javascript:alert(1)' }), /<img/);
});
test('uses distinct printable titles for a récipe and an exam order', () => {
  assert.match(buildClinicalReportPrintHtml({ ...fixture, documentType: 'prescription' }), /<title>Récipe médico/);
  assert.match(buildClinicalReportPrintHtml({ ...fixture, documentType: 'examOrder' }), /<title>Orden de exámenes/);
});

test('exam order prints patient identity before the exam and issuer; the prescription is unchanged',()=>{
 const inputs={...fixture,title:'Examen ficticio A',content:'Indicación de prueba',professionalMpps:'MPPS-ejemplo'};
 const html=buildClinicalReportPrintHtml({...inputs,documentType:'examOrder'});
 assert.ok(html.indexOf('Datos del paciente') < html.indexOf(inputs.patientName));
 assert.ok(html.indexOf(inputs.patientName) < html.indexOf(inputs.title));
 assert.ok(html.indexOf(inputs.title) < html.indexOf(inputs.content));
 assert.ok(html.indexOf(inputs.content) < html.indexOf('Datos del profesional'));
 assert.ok(html.indexOf('Datos del profesional')<html.indexOf('Firma y sello'));
 for(const type of ['prescription'] as const){
  const other=buildClinicalReportPrintHtml({...inputs,documentType:type});
  assert.ok(other.indexOf(inputs.title)<other.indexOf(inputs.patientName));
  assert.ok(other.indexOf('Datos del profesional')<other.indexOf(inputs.content));
 }
});

test('report puts professional details first, formats filled sections, and uses a safe clinic footer', () => {
  const html = buildClinicalReportPrintHtml({
    ...fixture, title: 'Informe', companyAddress: 'Clínica <ficticia>',
    professionalMpps: 'MPPS-PRUEBA', professionalCmeb: 'CMEB-PRUEBA',
    content: 'Antecedentes: Primera nota.\nSegunda línea.\n\nExamen físico:\n\nPlan de tratamiento: Plan ficticio.\n\n## Control <ficticio>\nTexto libre.',
  });
  assert.match(html, /<h1 class="report-title">Informe<\/h1>/);
  assert.doesNotMatch(html, /Contenido del informe|<h2>Examen físico|report-subtitle">Informe|<dt>Profesional responsable/);
  assert.ok(html.indexOf('MPPS-PRUEBA') < html.indexOf(fixture.patientName));
  assert.ok(html.indexOf(fixture.patientName) < html.indexOf('>Informe</h1>'));
  assert.match(html, /<h2>Antecedentes<\/h2><p class="report-text">Primera nota\.\nSegunda línea\./);
  assert.match(html, /<h2>Control &lt;ficticio&gt;<\/h2>/);
  assert.ok(html.indexOf('Firma y sello') < html.indexOf('Clínica &lt;ficticia&gt;'));
  assert.doesNotMatch(buildClinicalReportPrintHtml({ ...fixture, documentType: 'examOrder', companyAddress: 'No mostrar' }), /No mostrar/);
  assert.doesNotMatch(buildClinicalReportPrintHtml({ ...fixture, companyAddress: ' ' }), /<footer class="report-address">/);
});

test('prints recorded identification, lists and the issuer name only on the report', () => {
  const extra = {patientNationalId:'DEMO-123',patientPhone:'555-PRUEBA',patientAge:'18 años'};
  const input = {...fixture,...extra,content:'Impresión diagnóstica:\n• Hallazgo <de prueba>\n• Otro hallazgo\n\nPlan de tratamiento:\n1. Punto uno\n2. Punto dos'};
  const html = buildClinicalReportPrintHtml(input);
  for (const value of Object.values(extra)) assert.ok(html.indexOf(value) < html.indexOf('>Informe</h1>'));
  assert.match(html, /<ul class="report-list"><li>Hallazgo &lt;de prueba&gt;<\/li><li>Otro hallazgo<\/li><\/ul>/);
  assert.match(html, /<ol class="report-list"><li>Punto uno<\/li><li>Punto dos<\/li><\/ol>/);
  assert.match(html, /Firma y sello del profesional<strong class="signature-name">Profesional de prueba<\/strong>/);
  const order = buildClinicalReportPrintHtml({...input,documentType:'examOrder'});
  for (const value of Object.values(extra)) assert.equal(order.includes(value),false);
});

test('the physical exam groups only recorded readings and preserves free notes', () => {
  const html = buildClinicalReportPrintHtml({...fixture, content:'Examen físico:\nPANI: 99/60 mmHg\nLlenado capilar: >4 s\nObservación de muestra.'});
  assert.match(html,/<dl class="exam-measurements"><div><dt>PANI<\/dt><dd>99\/60 mmHg<\/dd><\/div>/);
  assert.match(html,/<dt>Llenado capilar<\/dt><dd>&gt;4 s<\/dd>/);
  assert.doesNotMatch(html,/<dt>FC<\/dt>/);
  assert.match(html,/<p class="report-text">Observación de muestra.<\/p>/);
});

test('informe, récipe y orden imprimen los datos opcionales suministrados sin campos vacíos', () => {
  for (const documentType of ['report','prescription','examOrder'] as const) {
    const partial = buildClinicalReportPrintHtml({...fixture,documentType,professionalTitle:'Odontóloga',professionalMpps:'DEMO-1'});
    assert.match(partial,/DEMO-1/);
    assert.doesNotMatch(partial,/CMEB|Especialidad/);
    const full = buildClinicalReportPrintHtml({...fixture,documentType,professionalTitle:'Odontóloga',
      professionalMpps:'DEMO-1',professionalCmeb:'DEMO-2',professionalSpecialty:'Especialidad ficticia'});
    assert.match(full,/DEMO-1/);
    assert.match(full,/DEMO-2/);
    assert.match(full,/Especialidad ficticia/);
  }
});

test('informe, récipe y orden mantienen COV y CMEB como códigos distintos', () => {
  for (const documentType of ['report','prescription','examOrder'] as const) {
    const dental=buildClinicalReportPrintHtml({...fixture,documentType,professionalCov:'DENTAL-001'});
    assert.match(dental,/COV/);
    assert.match(dental,/DENTAL-001/);
    assert.doesNotMatch(dental,/CMEB/);
    const medical=buildClinicalReportPrintHtml({...fixture,documentType,professionalCmeb:'MEDICAL-001'});
    assert.match(medical,/CMEB/);
    assert.match(medical,/MEDICAL-001/);
    assert.doesNotMatch(medical,/COV/);
  }
});

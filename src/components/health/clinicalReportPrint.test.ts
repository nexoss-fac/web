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
  assert.equal(html.split(encoded).length, 8);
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

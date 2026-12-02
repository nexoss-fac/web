import { companyDocumentLogoMarkup } from '../../domain/companyDocumentBrand.ts';

export interface ClinicalReportPrintInput {
  companyName?: string;
  companyLogo?: string;
  documentType?: 'report' | 'prescription' | 'examOrder';
  professionalTitle?: string;
  professionalSpecialty?: string;
  professionalMpps?: string;
  professionalCmeb?: string;
  patientName: string;
  patientId?: string;
  date?: string;
  professional?: string;
  title?: string;
  content: string;
}

const escapeHtml = (input: string) => input.replace(/[&<>"']/g, (part) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[part] ?? part
));

/** Renders only the explicitly supplied patient-facing report and its identifying fields. */
export function buildClinicalReportPrintHtml(input: ClinicalReportPrintInput): string {
  const company = input.companyName?.trim() || 'NEXOSS';
  const labels = {
    report: { document: 'Informe clínico', body: 'Contenido del informe' },
    prescription: { document: 'Récipe médico', body: 'Medicamento e indicaciones' },
    examOrder: { document: 'Orden de exámenes', body: 'Examen e indicaciones' },
  };
  const label = labels[input.documentType ?? 'report'];
  const title = input.title?.trim() || label.document;
  const logo = companyDocumentLogoMarkup(input.companyLogo);
  const issuer = [
    ['Título', input.professionalTitle],
    ['Especialidad', input.professionalSpecialty],
    ['MPPS', input.professionalMpps],
    ['CMEB', input.professionalCmeb],
  ].filter((entry): entry is [string, string] => typeof entry[1] === 'string' && Boolean(entry[1].trim()));
  const examOrder = input.documentType === 'examOrder';
  const fields: Array<[string, string]> = [
    ['Paciente', input.patientName.trim() || 'No indicado'],
    ['N.º de historia', input.patientId?.trim() || ''],
    ['Fecha de emisión', input.date?.trim() || ''],
    ...(!examOrder ? [['Profesional responsable', input.professional?.trim() || ''] as [string,string]] : []),
  ];
  const metadata = fields
    .filter(([, value]) => value)
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join('');
  const content = input.content.trim() ? input.content : 'Sin contenido registrado.';
  const examNameInContent = content.trimStart().split(/\r?\n/,1)[0].trim() === 'Examen: ' + title;
  const issuerFields: Array<[string,string]> = examOrder && input.professional?.trim()
    ? [['Profesional responsable',input.professional.trim()],...issuer] : issuer;
  const issuerMarkup = issuerFields.length ? `<section class="issuer" aria-labelledby="datos-profesionales"><h2 id="datos-profesionales">Datos del profesional</h2><dl class="metadata">${issuerFields.map(([key,value]) => `<div><dt>${key}</dt><dd>${escapeHtml(value.trim())}</dd></div>`).join('')}</dl></section>` : '';


  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,noarchive">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(label.document)}</title>
<style>
  @page { size: A4; margin: 17mm 17mm 19mm; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f1f5f9; color: #172033; font: 11pt/1.55 system-ui, sans-serif; }
  .tools { padding: 14px 18px; text-align: center; }
  .tools button { border: 0; border-radius: 6px; background: #163753; color: white; cursor: pointer; font: inherit; font-weight: 600; padding: 8px 18px; }
  .tools button:focus-visible { outline: 2px solid #2f6696; outline-offset: 3px; }
  .sheet { width: min(100%, 210mm); margin: 0 auto 20px; padding: clamp(16px, 7vw, 17mm); background: white; }
  .heading { border-bottom: 1px solid #a6b5c4; padding-bottom: 12px; margin-bottom: 18px; }
  .document-brand { display: flex; gap: 12px; align-items: center; }
  .brand-logo { width: 28mm; height: 19mm; flex: none; }
  .brand-logo img { display: block; width: 100%; height: 100%; object-fit: contain; }
  .issuer { margin: 0 0 18px; padding: 9px 12px; border: 1px solid #d3dde5; border-radius: 5px; }
  .issuer .metadata { margin: 0; }
  .document-type { font-size: 9pt; color: #3d4a60; margin: 0; }
  .company { font-size: 14pt; font-weight: 700; color: #163753; margin: 0 0 3px; }
  h1 { font-size: 20pt; line-height: 1.2; margin: 15px 0 0; }
  h2 { font-size: 12pt; color: #163753; margin: 0 0 6px; }
  .metadata { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 20px; margin: 0 0 22px; }
  dt { color: #3d4a60; font-size: 9pt; }
  dd { font-weight: 600; margin: 1px 0 0; }
  .company, h1, dd, .report-text { overflow-wrap: anywhere; }
  .report-text { white-space: pre-wrap; margin: 0; orphans: 3; widows: 3; }
  .exam-issuer { margin-top: 18px; }
  .signature { margin-top: 32px; width: min(100%, 75mm); border-top: 1px solid #64748b; padding-top: 4px; font-size: 9pt; color: #3d4a60; }
  @media screen and (max-width: 420px) { .metadata { grid-template-columns: 1fr; } }
  @media print {
    body { background: white; }
    .tools { display: none; }
    .sheet { width: auto; margin: 0; padding: 0; }
    .heading, .metadata > div, .signature, .issuer { break-inside: avoid; }
    h2 { break-after: avoid; }
  }
</style>
</head>
<body>
<div class="tools"><button id="print-report" type="button">Imprimir o guardar PDF</button></div>
<main class="sheet">
  <header class="heading">
    <div class="document-brand">
      ${logo ? `<div class="brand-logo">${logo}</div>` : ''}
      <div><p class="company">${escapeHtml(company)}</p>${examOrder ? '' : `<p class="document-type">${escapeHtml(label.document)}</p>`}</div>
    </div>
    <h1>${escapeHtml(examOrder ? label.document : title)}</h1>
  </header>
  ${examOrder ? '<h2>Datos del paciente</h2>' : ''}
  <dl class="metadata" aria-label="${examOrder ? 'Datos del paciente' : 'Datos del informe'}">${metadata}</dl>
  ${examOrder ? '' : issuerMarkup}
  <section aria-labelledby="contenido-informe">
    <h2 id="contenido-informe">${escapeHtml(label.body)}</h2>
    ${examOrder && title !== label.document && !examNameInContent ? `<p><strong>${escapeHtml(title)}</strong></p>` : ''}
    <p class="report-text">${escapeHtml(content)}</p>
  </section>
${examOrder && issuerMarkup ? `<div class="exam-issuer">${issuerMarkup}</div>` : ''}
  <footer class="signature">Firma y sello del profesional</footer>
</main>
</body>
</html>`;
}

/** Opens a printable, ephemeral document. Returns false if the print window is unavailable. */
export function openClinicalReportPrint(
  input: ClinicalReportPrintInput,
  browser: Window | undefined = typeof window === 'undefined' ? undefined : window,
): boolean {
  if (!browser) return false;
  let popup: Window | null = null;

  try {
    popup = browser.open('about:blank', '_blank', 'popup,width=900,height=780');
    if (!popup) return false;
    const printWindow = popup;
    printWindow.opener = null;
    printWindow.document.open();
    printWindow.document.write(buildClinicalReportPrintHtml(input));
    printWindow.document.close();
    const printButton = printWindow.document.getElementById('print-report');
    if (!printButton) {
      printWindow.close();
      return false;
    }
    printButton.addEventListener('click', () => {
      const logo = printWindow.document.querySelector<HTMLImageElement>('.brand-logo img');
      if (logo && !logo.complete && typeof logo.decode === 'function') {
        void Promise.race([logo.decode().catch(() => undefined), new Promise(resolve => browser.setTimeout(resolve, 1800))]).then(() => printWindow.print());
      } else printWindow.print();
    });
    printWindow.focus();
    return true;
  } catch {
    try { popup?.close(); } catch { /* The browser controls popups. */ }
    return false;
  }
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { DENTAL_STUDY_MAX_BYTES, dentalStudyPath } from '../../src/domain/dentalStudies.ts';
import { dentalRadiographReviewPath, emptyDentalRadiographReview, type DentalRadiographSnapshot } from '../../src/domain/dentalRadiographReview.ts';
import { registerDentalStudyRoutes } from './dentalStudyRoutes.ts';
import { sniffDentalStudyFile } from './dentalStudyFiles.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jwS0AAAAASUVORK5CYII=', 'base64');
function makePdf(): Buffer {
  const header = '%PDF-1.4\n';
  const object = '1 0 obj\n<</Type /Catalog>>\nendobj\n';
  const xref = 'xref\n0 2\n0000000000 65535 f\n0000000009 00000 n\n';
  return Buffer.from(header + object + xref + 'trailer\n<</Size 2 /Root 1 0 R>>\nstartxref\n' + (header.length + object.length) + '\n%%EOF\n');
}

test('recognizes bytes only, rejects unsupported or truncated images and excessive dimensions', () => {
  assert.equal(sniffDentalStudyFile(png), 'image/png');
  assert.equal(sniffDentalStudyFile(makePdf()), 'application/pdf');
  assert.equal(sniffDentalStudyFile(png.subarray(0, png.length - 1)), null);
  const excessive = Buffer.from(png);
  excessive.writeUInt32BE(40_000, 16);
  assert.equal(sniffDentalStudyFile(excessive), null);
  assert.equal(sniffDentalStudyFile(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(sniffDentalStudyFile(Buffer.from('%PDF-1.4\nsolo encabezado')), null);
  assert.equal(sniffDentalStudyFile(Buffer.alloc(DENTAL_STUDY_MAX_BYTES + 1)), null);
});

type SQL = NonNullable<ReturnType<Parameters<typeof registerDentalStudyRoutes>[1]['getNeonSql']>>;
interface Row {
  id: string;
  company_id: string;
  patient_id: string;
  consultation_id: string | null;
  kind: string;
  study_date: string;
  label: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  base64: string;
  uploaded_at: string;
}

test('private study HTTP flow keeps metadata and exact bytes scoped to tenant and patient', async () => {
  const stored: Row[] = [];
  const reviews = new Map<string, DentalRadiographSnapshot[]>();
  let dbCalls = 0;
  const sql = (async (parts: TemplateStringsArray, ...params: unknown[]) => {
    dbCalls += 1;
    const query = parts.map((s, i) => s + (i < params.length ? '$' + (i + 1) : '')).join('');
    if (query.includes('FROM health_professional_profiles')) {
      const [company, user] = params;
      return ['company-a', 'company-b'].includes(company as string) && user === 'staff-demo'
        ? [{ fullName: 'Profesional ficticia', professionalTitle: 'Odontóloga', specialty: 'Odontología', mpps: '123', cmeb: '456' }]
        : [];
    }
    if (query.includes('INSERT INTO health_dental_radiograph_reviews')) {
      const [revision, serialized, author, reviewer, company, patient, studyId, expected] = params;
      assert.equal(author, 'staff-demo');
      assert.equal(reviewer, 'Profesional ficticia');
      assert.match(query, /s\.company_id=\$5 AND s\.patient_id=\$6 AND s\.id=\$7::uuid AND s\.kind='radiograph'/);
      assert.match(query, /ON CONFLICT \(company_id,patient_id,study_id,revision\) DO NOTHING/);
      if (!stored.some(row => row.company_id === company && row.patient_id === patient && row.id === studyId && row.kind === 'radiograph')) return [];
      const entries = reviews.get(studyId as string) || [];
      if (expected !== entries.length) return [];
      const record: DentalRadiographSnapshot = {
        revision: revision as number, assessment: JSON.parse(serialized as string),
        reviewer: reviewer as string, reviewedAt: '2026-12-02T18:00:00Z',
      };
      reviews.set(studyId as string, [...entries, record]);
      return [record];
    }
    if (query.includes('WITH target AS')) {
      const [company, patient, studyId, revision] = params;
      assert.match(query, /s\.company_id=\$1 AND s\.patient_id=\$2 AND s\.id=\$3::uuid AND s\.kind='radiograph'/);
      if (!stored.some(row => row.company_id === company && row.patient_id === patient && row.id === studyId && row.kind === 'radiograph')) return [];
      const entries = reviews.get(studyId as string) || [];
      const record = revision === null ? entries.at(-1) : entries.find(item => item.revision === revision);
      const history = [...entries].reverse().map(({ assessment, ...rest }) => rest);
      return [{ record: record || null, history }];
    }
    if (query.includes('INSERT INTO health_dental_studies')) {
      const [id, company, visit, kind, date, label, mime, size, hash, base64, user, patient, visit2, visit3] = params as [string, string, string | null, string, string, string, string, number, string, string, string, string, string | null, string | null];
      assert.equal(visit, visit2);
      assert.equal(visit, visit3);
      assert.equal(user, 'staff-demo');
      assert.match(query, /c\.id = \$14 AND c\.patient_id = p\.id/);
      assert.equal(createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex'), hash);
      if (!['patient-a', 'patient-b'].includes(patient) || (visit && visit !== 'visit-' + patient)) return [];
      const row = { id, company_id: company, patient_id: patient, consultation_id: visit, kind, study_date: date, label,
        mime_type: mime, size_bytes: size, sha256: hash, base64, uploaded_at: '2026-12-02T17:00:00Z' };
      stored.push(row);
      return [row];
    }
    if (query.includes('LEFT JOIN LATERAL')) {
      const [company, limit, offset, patient] = params;
      assert.match(query, /WHERE company_id = \$1 AND patient_id = p\.id/);
      if (!['patient-a', 'patient-b'].includes(patient as string)) return [];
      const rows = stored.filter(row => row.company_id === company && row.patient_id === patient)
        .slice(offset as number, (offset as number) + (limit as number));
      return rows.length ? rows : [{ id: null }];
    }
    if (query.includes("encode(bytes, 'base64')")) {
      const [head, company, patient, id] = params;
      assert.match(query, /WHERE company_id = \$2 AND patient_id = \$3 AND id = \$4::uuid/);
      return stored.filter(row => row.company_id === company && row.patient_id === patient && row.id === id)
        .map(row => ({ ...row, base64: head ? null : row.base64 }));
    }
    assert.fail('Unexpected SQL');
  }) as unknown as SQL;
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use((req, _res, next) => {
    // This fake auth adapter exists only in the test. Production attaches
    // tenant context after Firebase auth, membership and policy checks.
    if (req.get('x-test-club')) {
      (req as TenantAuthenticatedRequest).tenant = {
        uid: req.get('x-test-uid') || 'staff-demo', companyId: req.get('x-test-club')!,
        role: (req.get('x-test-role') || 'doctor') as 'doctor',
        industryTemplate: 'health',
        ...(req.get('x-test-general') ? {} : { healthSpecialty: 'dentistry' }),
      };
    }
    next();
  });
  registerDentalStudyRoutes(app, { getNeonSql: () => sql, initDatabaseSchema: async () => {} });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const upload = (patient: string, bytes: Buffer, headers: Record<string, string> = {}) => fetch(origin + dentalStudyPath(patient), {
    method: 'POST',
    body: new Uint8Array(bytes),
    headers: {
      'x-test-club': 'company-a', 'content-type': 'application/octet-stream',
      'x-nexoss-study-kind': 'photograph', 'x-nexoss-study-date': '2026-12-02',
      'x-nexoss-study-label': encodeURIComponent('  Vista clínica  '),
      ...headers,
    },
  });
  const auth = { 'x-test-club': 'company-a' };
  try {
    const patientUrl = origin + dentalStudyPath('patient-a');
    for (const headers of [{}, { ...auth, 'x-test-role': 'auditor' }, { ...auth, 'x-test-role': 'cashier' }, { ...auth, 'x-test-general': 'true' }]) {
      assert.equal((await fetch(patientUrl, { headers })).status, 403);
    }
    assert.equal(dbCalls, 0);
    assert.equal((await fetch(origin + dentalStudyPath('missing'), { headers: auth })).status, 404);
    assert.equal((await upload('patient-a', png, { 'x-nexoss-study-date': '2026-02-30' })).status, 400);
    assert.equal((await upload('patient-a', png, { 'x-nexoss-visit-id': 'visit-patient-b' })).status, 404);
    assert.equal((await upload('patient-a', Buffer.from('not a png'))).status, 415);
    assert.equal((await upload('patient-a', makePdf())).status, 415);
    assert.equal((await upload('patient-a', Buffer.alloc(DENTAL_STUDY_MAX_BYTES + 1))).status, 413);
    const saved = await upload('patient-a', png, { 'x-nexoss-visit-id': 'visit-patient-a' });
    assert.equal(saved.status, 201);
    const { study } = await saved.json();
    assert.equal(study.label, 'Vista clínica');
    assert.equal(study.consultationId, 'visit-patient-a');
    assert.equal(study.sizeBytes, png.length);
    assert.equal('base64' in study, false);
    const listed = await fetch(patientUrl, { headers: auth });
    assert.deepEqual((await listed.json()).studies, [study]);
    assert.deepEqual((await (await fetch(patientUrl, { headers: { 'x-test-club': 'company-b' } })).json()).studies, []);
    const fileUrl = origin + dentalStudyPath('patient-a', study.id);
    assert.equal((await fetch(fileUrl, { headers: { 'x-test-club': 'company-b' } })).status, 404);
    assert.equal((await fetch(origin + dentalStudyPath('patient-b', study.id), { headers: auth })).status, 404);
    const delivered = await fetch(fileUrl, { headers: auth });
    assert.equal(delivered.status, 200);
    assert.match(delivered.headers.get('content-disposition')!, /^attachment;/);
    assert.equal(delivered.headers.get('cache-control'), 'private, no-store');
    assert.equal(delivered.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await delivered.arrayBuffer()), png);
    const deliveredHead = await fetch(fileUrl, { headers: auth, method: 'HEAD' });
    assert.equal(deliveredHead.headers.get('content-length'), String(png.length));
    assert.equal((await deliveredHead.arrayBuffer()).byteLength, 0);
    const pdf = makePdf();
    const rx = await upload('patient-a', pdf, { 'x-nexoss-study-kind': 'radiograph' });
    assert.equal(rx.status, 201);
    const rxId = (await rx.json()).study.id;
    const rxFile = await fetch(origin + dentalStudyPath('patient-a', rxId), { headers: auth });
    assert.equal(rxFile.headers.get('content-type'), 'application/pdf');
    assert.match(rxFile.headers.get('content-disposition')!, /^attachment;/);
    assert.match(rxFile.headers.get('content-security-policy')!, /sandbox/);
    assert.deepEqual(Buffer.from(await rxFile.arrayBuffer()), pdf);

    const reviewUrl = origin + dentalRadiographReviewPath('patient-a', rxId);
    const assessment = { ...emptyDentalRadiographReview(), findings: 'Hallazgo ficticio revisado.', nextStep: 'Correlacionar con la consulta de prueba.' };
    const writeReview = (revision: number, url = reviewUrl, headers: Record<string, string> = auth, fields = assessment) =>
      fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ revision, assessment: fields }) });

    const beforeDenied = dbCalls;
    for (const role of ['owner', 'admin', 'cashier', 'auditor']) {
      const headers = { ...auth, 'x-test-role': role };
      assert.equal((await fetch(reviewUrl, { headers })).status, 403);
      assert.equal((await writeReview(0, reviewUrl, headers)).status, 403);
    }
    assert.equal((await fetch(reviewUrl)).status, 403);
    assert.equal((await fetch(reviewUrl, { headers: { ...auth, 'x-test-general': 'true' } })).status, 403);
    assert.equal(dbCalls, beforeDenied);

    const firstRead = await fetch(reviewUrl, { headers: auth });
    assert.equal(firstRead.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await firstRead.json(), { record: null, history: [] });
    const wrongPatient = origin + dentalRadiographReviewPath('patient-b', rxId);
    const originalPhoto = origin + dentalRadiographReviewPath('patient-a', study.id);
    for (const url of [wrongPatient, originalPhoto]) {
      assert.equal((await fetch(url, { headers: auth })).status, 404);
      assert.equal((await writeReview(0, url)).status, 404);
    }
    const wrongCompany = { 'x-test-club': 'company-b' };
    assert.equal((await fetch(reviewUrl, { headers: wrongCompany })).status, 404);
    assert.equal((await writeReview(0, reviewUrl, wrongCompany)).status, 404);
    const incompleteProfile = await writeReview(0, reviewUrl, { ...auth, 'x-test-uid': 'no-profile' });
    assert.equal(incompleteProfile.status, 409);
    assert.equal((await incompleteProfile.json()).code, 'PROFESSIONAL_PROFILE_REQUIRED');

    const first = await writeReview(0);
    assert.equal(first.status, 201);
    assert.deepEqual(await first.json(), { record: { revision: 1, reviewer: 'Profesional ficticia', reviewedAt: '2026-12-02T18:00:00Z', assessment } });
    const stale = await writeReview(0);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, 'RADIOGRAPH_REVIEW_CONFLICT');
    const assessment2 = { ...assessment, findings: 'Hallazgo ficticio corregido.' };
    assert.equal((await writeReview(1, reviewUrl, auth, assessment2)).status, 201);
    const latest = await (await fetch(reviewUrl, { headers: auth })).json();
    assert.deepEqual(latest.record.assessment, assessment2);
    assert.deepEqual(latest.history.map(({ revision }: { revision: number }) => revision), [2, 1]);
    assert.ok(latest.history.every((entry: Record<string, unknown>) => !('assessment' in entry) && !('reviewer_id' in entry)));
    const original = await (await fetch(reviewUrl + '?revision=1', { headers: auth })).json();
    assert.deepEqual(original.record.assessment, assessment);
    assert.equal((await fetch(reviewUrl + '?revision=3', { headers: auth })).status, 404);
    assert.equal((await fetch(reviewUrl + '?revision=-1', { headers: auth })).status, 400);
    assert.equal((await writeReview(2, reviewUrl, auth, { ...assessment, quality: 'not-assessable' })).status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

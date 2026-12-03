import assert from 'node:assert/strict';
import test from 'node:test';
import { companyDocumentLogoMarkup, normalizeCompanyDocumentLogo, parseCompanyDocumentIdentity } from './companyDocumentBrand.ts';

const logo = 'data:image/png;base64,AAAA';
test('every supported upload format and secure saved URLs are accepted', () => {
  for (const format of ['png', 'jpeg', 'webp']) {
    const source = 'data:image/' + format + ';base64,AAAA';
    assert.equal(normalizeCompanyDocumentLogo(source), source);
  }
  assert.equal(normalizeCompanyDocumentLogo('https://example.invalid/logo.png'), 'https://example.invalid/logo.png');
});
test('unsupported, oversized or unsafe sources never become print image markup', () => {
  for (const source of ['javascript:alert(1)', '//example.invalid/a', 'data:image/svg+xml;base64,AAAA', 'data:image/png;base64,AAAA" onerror="x', 'https://user:pass@example.invalid/a', 'http://example.invalid/a', 'data:image/png;base64,' + 'A'.repeat(700_000)]) {
    assert.equal(companyDocumentLogoMarkup(source), '');
  }
  assert.equal(companyDocumentLogoMarkup(undefined), '');
  assert.match(companyDocumentLogoMarkup('https://example.invalid/?x=one&y=two'), /x=one&amp;y=two/);
});
test('a response for another tenant can never provide the active document logo', () => {
  const response = { company: { id: 'company-b', legalName: 'Empresa B', tradeName: 'Marca B', logoUrl: logo } };
  assert.equal(parseCompanyDocumentIdentity(response, 'company-a'), null);
  assert.equal(parseCompanyDocumentIdentity({ company: { logoUrl: logo } }, 'company-b'), null);
  assert.deepEqual(parseCompanyDocumentIdentity(response, 'company-b'), {
    companyId: 'company-b', companyName: 'Marca B', logoUrl: logo, printAddress: '',
  });
  assert.equal(parseCompanyDocumentIdentity({ company: { id: 'company-b', logoUrl: false } }, 'company-b')?.logoUrl, '');
});

test('uses only the matching clinic and prefers the main branch address', () => {
  const company = { id: 'clinic-a', address: 'Dirección fiscal', mainBranchAddress: ' Dirección sede ' };
  assert.equal(parseCompanyDocumentIdentity({ company }, 'clinic-b'), null);
  assert.equal(parseCompanyDocumentIdentity({ company }, 'clinic-a')?.printAddress, 'Dirección sede');
  assert.equal(parseCompanyDocumentIdentity({ company: { ...company, mainBranchAddress: ' ' } }, 'clinic-a')?.printAddress, 'Dirección fiscal');
});

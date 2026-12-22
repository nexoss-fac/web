import test from 'node:test';
import assert from 'node:assert/strict';
import {commercialCreditTermDays,commercialDeliveryDates,creditTermLabel,FITGURT_DELIVERY_COMPANY_ID,requestedFitgurtCreditTerm} from './commercialDeliveryDate.ts';

test('créditos Fitgurt a siete días a partir de la entrega, no de la emisión', () => {
  const now = new Date('2026-12-24T22:00:00Z');
  const term = commercialCreditTermDays(FITGURT_DELIVERY_COMPANY_ID, 7);
  assert.equal(commercialDeliveryDates('2026-12-23', now, term)?.dueAt.toISOString(), '2026-12-30T16:00:00.000Z');
  assert.equal(commercialDeliveryDates('2026-12-23', now, term)?.visitDueAt.toISOString(), '2026-12-26T16:00:00.000Z');
  assert.equal(commercialDeliveryDates('2026-12-25', now, term), null);
  assert.equal(creditTermLabel(7), 'Crédito a 7 días desde la entrega');
});
test('históricas y otras empresas conservan 15 días; no acepta plazo de siete al contado', () => {
  assert.equal(commercialCreditTermDays(FITGURT_DELIVERY_COMPANY_ID, null), 15);
  assert.equal(commercialCreditTermDays('otra-empresa', 7), 15);
  assert.equal(requestedFitgurtCreditTerm(FITGURT_DELIVERY_COMPANY_ID, 'credito', 7), 7);
  assert.equal(requestedFitgurtCreditTerm(FITGURT_DELIVERY_COMPANY_ID, 'credito', 15), null);
  assert.equal(requestedFitgurtCreditTerm(FITGURT_DELIVERY_COMPANY_ID, 'contado', 7), undefined);
  assert.equal(requestedFitgurtCreditTerm('otra-empresa', 'credito', 7), undefined);
  assert.equal(requestedFitgurtCreditTerm(FITGURT_DELIVERY_COMPANY_ID, 'credito', '7'), undefined);
  assert.equal(requestedFitgurtCreditTerm(undefined, 'credito', undefined), null);
  assert.equal(creditTermLabel(null), 'Crédito');
});

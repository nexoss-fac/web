import assert from 'node:assert/strict';
import test from 'node:test';
import { GoogleGenAI } from '@google/genai';
import { analyzePurchaseInvoice } from './purchaseInvoiceAi.ts';

const dummyBytes = Buffer.from('FACTURA FICTICIA QA-0001 | NO VÁLIDA | Base Bs 100 | IVA Bs 16 | Total Bs 116').toString('base64');
const good = {
  documentType: 'factura', supplierName: 'Proveedor Ficticio QA', supplierTaxId: 'J-00000000-0',
  invoiceNumber: 'QA-0001', issueDate: '2026-12-08', currency: 'VES', subtotal: 100,
  taxTotal: 16, grandTotal: 116,
  lines: [{ description: 'Insumo ficticio', quantity: 2, unit: 'unidades', unitCost: 50,
    lineTotal: 116, inventoryClassification: 'Materia prima' }],
};

function harness(outcomes: Array<number | string>){
  const calls: {model: string; mime: string; data: string}[] = [];
  const ai = new GoogleGenAI({
    apiKey: 'synthetic-key-no-network',
    httpOptions: {
      timeout: 15000, retryOptions: { attempts: 1 },
      fetch: async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        const body = JSON.parse(String(init?.body ?? 'null'));
        calls.push({
          model: url.match(/models\/([^:]+):generateContent/)?.[1] ?? '',
          mime: body.contents[0].parts[0].inlineData.mimeType,
          data: body.contents[0].parts[0].inlineData.data,
        });
        const outcome = outcomes[calls.length - 1];
        assert.notEqual(outcome, undefined, 'unexpected provider attempt');
        if (typeof outcome === 'number') {
          return Response.json({error: { code: outcome, message: 'Falla ficticia de proveedor' }}, {status: outcome});
        }
        return Response.json({ candidates: [{content:{ role:'model', parts:[{text: outcome}]}}] });
      },
    },
  });
  return { calls, models: ai.models };
}

test('primary returns the reviewed purchase draft without calling backups', async () => {
  const {calls, models} = harness([JSON.stringify(good)]);
  const draft = await analyzePurchaseInvoice('data:image/jpeg;base64,' + dummyBytes, 'manufactura', models);
  assert.equal(draft.sourceModel, 'gemini-flash-latest');
  assert.equal(draft.taxTotal, 16);
  assert.equal(draft.grandTotal, 116);
  assert.equal(draft.lines[0].quantity, 2);
  assert.equal(calls.length, 1);
});

test('503 falls back to pinned model, preserving exact file bytes and MIME for PDF', async () => {
  const {calls, models} = harness([503, JSON.stringify(good)]);
  const draft = await analyzePurchaseInvoice('data:application/pdf;base64,' + dummyBytes, 'manufactura', models);
  assert.equal(draft.sourceModel, 'gemini-3.1-flash-lite');
  assert.equal(draft.invoiceNumber, 'QA-0001');
  assert.deepEqual(calls, [
    {model: 'gemini-flash-latest', mime:'application/pdf', data:dummyBytes},
    {model: 'gemini-3.1-flash-lite', mime:'application/pdf', data:dummyBytes},
  ]);
});

test('if the first two fail, a third model can return the draft', async () => {
  const {calls, models} = harness([503, 'texto inválido', JSON.stringify(good)]);
  const draft = await analyzePurchaseInvoice(dummyBytes, 'manufactura', models);
  assert.equal(draft.sourceModel, 'gemini-3.8-flash');
  assert.equal(calls.length, 3);
});

test('an auth error does not retry the same credentials across models', async () => {
  const {calls, models} = harness([401]);
  await assert.rejects(analyzePurchaseInvoice(dummyBytes, 'manufactura', models), {status: 401});
  assert.equal(calls.length, 1);
});

test('three temporary failures stop after one attempt per model', async () => {
  const {calls, models} = harness([503, 429, 503]);
  await assert.rejects(analyzePurchaseInvoice(dummyBytes, 'manufactura', models), /503:/);
  assert.equal(calls.length, 3);
});

test('unsupported format never sends bytes to the provider', async () => {
  const {calls, models} = harness([]);
  await assert.rejects(analyzePurchaseInvoice('data:image/gif;base64,' + dummyBytes, 'manufactura', models), /Formato no compatible/);
  assert.equal(calls.length, 0);
});

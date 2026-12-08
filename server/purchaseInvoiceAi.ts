import { GoogleGenAI } from '@google/genai';
import { logger } from './logger.ts';
import { normalizePurchaseInvoiceDraft, type PurchaseInvoiceDraft } from './purchases/purchaseInvoice.ts';

// Same order as the general receipt reader, scoped to purchases here.
const purchaseModels = ['gemini-flash-latest', 'gemini-3.1-flash-lite', 'gemini-3.8-flash'] as const;
type ModelClient = Pick<GoogleGenAI['models'], 'generateContent'>;
let client: GoogleGenAI | null = null;

function failureStatus(error: unknown): number {
  if (typeof error !== 'object' || !error) return 0;
  const entry = error as { status?: number };
  return typeof entry.status === 'number' ? entry.status : 0;
}

function mayUseBackup(error: unknown, status: number) {
  if (error instanceof SyntaxError) return true;
  if (status) return [408, 404, 429, 500, 502, 503, 504].includes(status);
  return error instanceof Error && (
    /^(AbortError|TimeoutError)$/.test(error.name) ||
    /fetch failed|ECONNRESET|ETIMEDOUT|timeout|socket|network/i.test(error.message)
  );
}
function getClient(): GoogleGenAI {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new Error('Servicio de IA no disponible: GEMINI_API_KEY no está configurada.');
  // One bounded request per model; the SDK should not add a second retry loop.
  if (!client) client = new GoogleGenAI({ apiKey: key, httpOptions: { timeout: 15000, retryOptions: { attempts: 1 } } });
  return client;
}

function parseDocument(input: string): { data: string; mimeType: string } {
  const match = input.match(/^data:([\w.+-]+\/[\w.+-]+);base64,(.+)$/s);
  return match ? { data: match[2], mimeType: match[1] } : { data: input, mimeType: 'image/jpeg' };
}

/**
 * Lee una factura de compra para revisión. Nunca guarda gastos, inventario ni asientos.
 * Acepta imágenes y PDF soportados por Gemini; la confirmación es una operación aparte.
 */
export async function analyzePurchaseInvoice(
  documentBase64: string,
  industry = 'comercio general',
  modelClient?: ModelClient,
): Promise<PurchaseInvoiceDraft> {
  const { data, mimeType } = parseDocument(documentBase64);
  if (!data || data.length < 50) throw new Error('El documento de compra no contiene datos válidos.');
  if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/i.test(mimeType)) {
    throw new Error('Formato no compatible. Usa una imagen JPG, PNG, WEBP o un PDF.');
  }

  const prompt = `Actúas como extractor documental de facturas de compra para un ERP multiempresa.
Sector de la empresa: ${industry.slice(0, 120)}.
Extrae EXCLUSIVAMENTE información visible en el documento. No inventes importes, códigos, RIF, fechas, unidades ni tasas. Si un dato no aparece o es ilegible, usa cadena vacía o cero y baja la confianza.
Identifica el EMISOR como proveedor, no el comprador.
Devuelve cada renglón de producto por separado, no agrupes líneas diferentes.
Distingue cantidad, unidad, costo unitario, descuento, base imponible, alícuota, impuesto de línea y total de línea.
No confundas el total de factura con un costo unitario.
La moneda debe ser USD o VES. Si no está impresa con claridad, déjala vacía.
Las clasificaciones permitidas son Materia prima, Mercancía, Productos en proceso, Productos terminados o Por clasificar. Clasifica según el sector y la descripción del artículo; si no es claro, Por clasificar.
El documento puede ser factura, nota_entrega u otro. No trates comprobantes de pago como facturas.
No calcules ni inventes tasas de cambio. No calcules importes faltantes.
Devuelve JSON con este esquema:
{
 "documentType":"factura|nota_entrega|otro",
 "supplierName":"","supplierTaxId":"","invoiceNumber":"","controlNumber":"","issueDate":"YYYY-MM-DD",
 "currency":"USD|VES|",
 "exchangeRate":0,
 "subtotal":0,"discountTotal":0,"taxableBase":0,"exemptBase":0,"taxTotal":0,"grandTotal":0,
 "confidence":"alta|media|baja",
 "lines":[{"description":"","sku":"","barcode":"","quantity":0,"unit":"","unitCost":0,"discount":0,"taxableBase":0,"taxRate":0,"taxAmount":0,"lineTotal":0,"inventoryClassification":"Materia prima|Mercancía|Productos en proceso|Productos terminados|Por clasificar","confidence":"alta|media|baja"}]
}
Responde solo JSON válido.`;
  const models = modelClient ?? getClient().models;
  for (const model of purchaseModels) {
    try {
      const response = await models.generateContent({
        model,
        contents: { parts: [{ inlineData: { mimeType, data } }, { text: prompt }] },
        config: { responseMimeType: 'application/json', temperature: 0.1 },
      });
      const raw = (response.text || '').replace(/^\`\`\`json\s*/i, '').replace(/\`\`\`\s*$/i, '').trim();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new SyntaxError('Respuesta de factura sin un objeto JSON.');
      }
      return normalizePurchaseInvoiceDraft(parsed, model);
    } catch (error) {
      const status = failureStatus(error);
      // Never log provider bodies or extracted document data.
      logger.warn(`[Gemini Purchase Invoice AI] Falló ${model}: ${status || (error instanceof Error ? error.name : 'Error')}`);
      if (!mayUseBackup(error, status)) throw error;
    }
  }
  throw new Error('503: Ningún modelo pudo completar la lectura de la factura de compra.');
}


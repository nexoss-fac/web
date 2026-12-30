import type { ShoeProduct } from '../types.ts';

type SaveResult = { saved: true; product: ShoeProduct } | { saved: false; error: string };

export async function requestCatalogProductSave(
  product: ShoeProduct,
  companyId: string,
  send: typeof fetch = fetch,
): Promise<SaveResult> {
  try {
    const response = await send('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Company-Id': companyId },
      body: JSON.stringify(product),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.saved !== true || result.product?.id !== product.id) {
      return { saved: false, error: result?.error || 'El servidor no confirmó el cambio.' };
    }
    const returnedImage = result.product.imagen_url || result.product.imagen;
    if (product.imagen && returnedImage !== product.imagen) {
      return { saved: false, error: 'El servidor no confirmó la foto seleccionada.' };
    }
    return { saved: true, product: { ...product, codigo_barras: result.product.codigo_barras ?? product.codigo_barras } };
  } catch {
    return { saved: false, error: 'Verifica tu conexión e intenta de nuevo.' };
  }
}

type BulkSaveResult = { saved: true; barcodes: Array<{id: string; codigo_barras: string | null}> } | { saved: false; error: string };

export async function requestCatalogBulkSave(products: ShoeProduct[], companyId: string, replaceExisting: boolean, send: typeof fetch = fetch): Promise<BulkSaveResult> {
  try {
    const response = await send('/api/products/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Company-Id': companyId },
      body: JSON.stringify({ products, replaceExisting }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.success !== true || result.count !== products.length) {
      return { saved: false, error: result?.error || 'El servidor no confirmó todas las variantes.' };
    }
    return { saved: true, barcodes: Array.isArray(result.barcodes) ? result.barcodes : [] };
  } catch {
    return { saved: false, error: 'No se confirmó la conexión. Comprueba el inventario antes de volver a enviar.' };
  }
}

export const POINT_OF_SALE_CATALOG_VIEWS = ['lista', 'tarjetas', 'galeria'] as const;
export type PointOfSaleCatalogView = typeof POINT_OF_SALE_CATALOG_VIEWS[number];

const DEFAULT_VIEW: PointOfSaleCatalogView = 'tarjetas';
type ViewStorage = Pick<Storage, 'getItem' | 'setItem'>;

function storageKey(companyId: string): string {
  return `nexoss:pos:catalog-view:${companyId}`;
}

export function readPointOfSaleCatalogView(companyId: string, storage?: ViewStorage): PointOfSaleCatalogView {
  if (!companyId) return DEFAULT_VIEW;
  try {
    const value = (storage ?? globalThis.localStorage)?.getItem(storageKey(companyId));
    return POINT_OF_SALE_CATALOG_VIEWS.find(view => view === value) ?? DEFAULT_VIEW;
  } catch {
    return DEFAULT_VIEW;
  }
}

export function writePointOfSaleCatalogView(companyId: string, view: PointOfSaleCatalogView, storage?: ViewStorage): void {
  if (!companyId) return;
  try {
    (storage ?? globalThis.localStorage)?.setItem(storageKey(companyId), view);
  } catch {
    // The chosen layout still works if browser storage is unavailable.
  }
}

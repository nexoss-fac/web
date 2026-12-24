type CatalogVariant = { categoria?: string; tipo?: string; talla?: string };
const collator = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

export function catalogVariantLabel(size?: string) {
  return String(size ?? '').trim();
}

function numericSize(size: string): number | undefined {
  const match = /^(?:talla\s+|eu\s*)?(\d{1,3}(?:[.,]\d+)?)(?:\s*eu)?$/i.exec(size);
  return match ? Number(match[1].replace(',', '.')) : undefined;
}

export function compareFootwearSizesDesc(left?: string, right?: string) {
  const a = catalogVariantLabel(left), b = catalogVariantLabel(right);
  if (!a || !b) return a ? -1 : b ? 1 : 0;
  const x = numericSize(a), y = numericSize(b);
  if (x !== undefined && y !== undefined) return y - x;
  if (x !== undefined) return -1;
  if (y !== undefined) return 1;
  return collator.compare(a, b);
}

export const isFootwearCatalogProduct = ({ categoria }: CatalogVariant) =>
  /^(?:calzado|zapatos?)$/i.test(categoria?.trim() || 'Calzado');

export function descendingFootwearTags(products: readonly CatalogVariant[]) {
  return Array.from(new Set(products.map(product => catalogVariantLabel(product.talla)).filter(Boolean)))
    .sort(compareFootwearSizesDesc);
}

export function orderFootwearCatalog<T extends CatalogVariant>(products: readonly T[]): T[] {
  // Leave apparel and accessories in their original places.
  const shoes = products.filter(isFootwearCatalogProduct).sort((a, b) =>
    collator.compare(a.tipo?.trim() || 'Otros', b.tipo?.trim() || 'Otros')
    || compareFootwearSizesDesc(a.talla, b.talla));
  let index = 0;
  return products.map(product => isFootwearCatalogProduct(product) ? shoes[index++] : product);
}

type FootwearScanVariant = CatalogVariant & {
  id: string;
  nombre?: string;
  marca?: string;
  modelo?: string;
  color?: string;
  genero?: string;
  es_original?: boolean;
  activo: boolean;
  stock: number;
  clasificacion_inventario?: string;
};

const normalizeIdentity = (value?: string) =>
  String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');

const knownIdentity = (value?: string) => {
  const key = normalizeIdentity(value);
  return /^(?:n\/?a|sin (?:modelo|marca|color)|generico|otro[s]?|desconocid[oa]|-)$/.test(key) ? '' : key;
};

function descriptiveName(product: FootwearScanVariant) {
  const name = normalizeIdentity(product.nombre);
  const genericWords = new Set([
    'calzado', 'zapato', 'zapatos', 'tenis', 'zapatilla', 'zapatillas', 'generico', 'generica', 'de', 'para',
    'modelo', 'deportivo', 'deportivos', 'casual', 'talla',
    ...[product.marca, product.tipo, product.color].flatMap(value => normalizeIdentity(value).split(/[^a-z0-9]+/)),
  ]);
  return name.split(/[^a-z0-9]+/).some(word => /[a-z]/.test(word) && !genericWords.has(word)) ? name : '';
}

/** Return the selectable rows in the current company's catalog, not additional cart lines. */
export function availableScannedFootwearSizes<T extends FootwearScanVariant>(scanned: T, catalog: readonly T[]): T[] {
  const brand = knownIdentity(scanned.marca);
  const color = knownIdentity(scanned.color);
  const model = knownIdentity(scanned.modelo);
  const name = descriptiveName(scanned);
  const eligible = catalog.filter(product =>
    product.activo && isFootwearCatalogProduct(product)
    && product.clasificacion_inventario !== 'Materia prima'
    && product.clasificacion_inventario !== 'Productos en proceso');

  // A sold-out reference can still disambiguate a legacy name. Resolve identity
  // before filtering by stock so that availability never changes model identity.
  const sameStyle = eligible.filter(product =>
    product.id !== scanned.id && !!brand && !!color
    && knownIdentity(product.marca) === brand && knownIdentity(product.color) === color
    && normalizeIdentity(product.genero) === normalizeIdentity(scanned.genero)
    && product.es_original === scanned.es_original);

  // Older products may have no model field. Match a distinctive exact name only
  // when it does not point to several different references.
  const byName = sameStyle.filter(product =>
    !!name && descriptiveName(product) === name && normalizeIdentity(product.tipo) === normalizeIdentity(scanned.tipo));
  const byNameIds = new Set(byName.map(product => product.id));
  const namedModels = new Set(byName.map(product => knownIdentity(product.modelo)).filter(Boolean));
  const candidates = sameStyle.filter(product => {
    const candidateModel = knownIdentity(product.modelo);
    if (model && candidateModel) return model === candidateModel;
    if ((!model && normalizeIdentity(scanned.modelo)) || (!candidateModel && normalizeIdentity(product.modelo))) return false;
    return byNameIds.has(product.id) && (model
      ? namedModels.size === 0 || (namedModels.size === 1 && namedModels.has(model))
      : namedModels.size <= 1);
  });
  const ids = new Set([scanned.id, ...candidates.map(product => product.id)]);
  return eligible.filter(product => product.stock > 0 && ids.has(product.id))
    .sort((left, right) => compareFootwearSizesDesc(left.talla, right.talla));
}

export function groupFootwearModels<T extends FootwearScanVariant>(
  visible: readonly T[],
  catalog: readonly T[] = visible,
  { splitByColor = false }: { splitByColor?: boolean } = {},
) {
  const identity = (product: T) => [knownIdentity(product.marca), normalizeIdentity(product.genero), product.es_original ?? null];
  const modelKey = (product: T, model: string) => {
    const color = knownIdentity(product.color);
    if (splitByColor && !color) return JSON.stringify(['sku', product.id]);
    return JSON.stringify(['model', ...identity(product), model, ...(splitByColor ? [color] : [])]);
  };
  const legacyKey = (product: T) => {
    const name = descriptiveName(product);
    return knownIdentity(product.marca) && knownIdentity(product.color) && name
      ? JSON.stringify(['legacy', ...identity(product), normalizeIdentity(product.tipo), knownIdentity(product.color), name])
      : '';
  };
  const references = new Map<string, Set<string>>();
  for (const product of catalog) {
    if (!product.activo || !isFootwearCatalogProduct(product)) continue;
    const legacy = legacyKey(product);
    const model = knownIdentity(product.modelo);
    if (!legacy || !model) continue;
    const models = references.get(legacy) ?? new Set<string>();
    models.add(model);
    references.set(legacy, models);
  }

  const groups = new Map<string, { key: string; variants: T[] }>();
  for (const product of visible) {
    const explicit = knownIdentity(product.modelo);
    const legacy = legacyKey(product);
    const models = references.get(legacy);
    const key = !isFootwearCatalogProduct(product) || !knownIdentity(product.marca)
      ? JSON.stringify(['sku', product.id])
      : explicit ? modelKey(product, explicit)
      : normalizeIdentity(product.modelo) || !legacy || (models?.size ?? 0) > 1
        ? JSON.stringify(['sku', product.id])
        : models?.size === 1 ? modelKey(product, Array.from(models)[0]) : legacy;
    const group = groups.get(key) ?? { key, variants: [] };
    group.variants.push(product);
    groups.set(key, group);
  }

  return Array.from(groups.values(), ({ key, variants }) => {
    variants.sort((a, b) => compareFootwearSizesDesc(a.talla, b.talla)
      || collator.compare(a.color ?? '', b.color ?? ''));
    const representative = variants.find(p => knownIdentity(p.modelo)) ?? variants[0];
    const label = representative.nombre || representative.modelo || 'Modelo sin nombre';
    return { key, label, representative, variants };
  });
}

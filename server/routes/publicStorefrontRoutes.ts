import { timingSafeEqual } from 'node:crypto';
import type { Express, Request, Response } from 'express';

export interface StorefrontTenant {
  companyId: string;
  companyName: string;
  secretReference: string | null;
  encryptedConnectionSecret: string | null;
}
export interface StorefrontProductRow {
  id: string; nombre: string; marca?: string | null; modelo?: string | null;
  tipo?: string | null; categoria?: string | null; color?: string | null;
  genero?: string | null; talla?: string | null; sku?: string | null;
  precio: number | string; stock: number | string;
  imagen_url?: string | null; descripcion?: string | null; updated_at?: Date | string | null;
}
export interface StorefrontProduct {
  id: string; name: string; brand: string; model: string; category: string;
  type: string; color: string; gender: string; price: number; stock: number;
  image: string; description: string; updatedAt: string | null;
  variants: Array<{ id: string; sku: string; size: string; color: string; stock: number; price: number }>;
}
export interface PublicStorefrontDependencies {
  getConfig(): { token?: string; companyId?: string };
  findTenant(companyId: string): Promise<StorefrontTenant | null>;
  getConnectionString(tenant: StorefrontTenant): Promise<string>;
  loadProductRows(tenant: StorefrontTenant, connectionString: string): Promise<StorefrontProductRow[]>;
  loadProductImage?(tenant: StorefrontTenant, connectionString: string, id: string): Promise<string | null>;
}
const normalizeCompany = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const imageIdPattern = /^[A-Za-z0-9_.:-]{1,64}$/;
function storefrontImage(row: StorefrontProductRow) {
  if (typeof row.imagen_url !== 'string') return '';
  if (row.imagen_url === 'nexoss-inline-photo' && imageIdPattern.test(String(row.id))) {
    return `/api/public/storefront/image/${encodeURIComponent(row.id)}`;
  }
  return /^https:\/\//i.test(row.imagen_url) ? row.imagen_url : '';
}

const allowedCompanyNames = new Set(['MAKDSHOP', 'MAKDESTUDIOCREATIVOCA', 'MAKDESTUDIOCREATIVO']);
function validToken(provided: string, expected: string): boolean {
  const a = Buffer.from(provided); const b = Buffer.from(expected);
  return a.length === b.length && a.length >= 32 && timingSafeEqual(a, b);
}
export function mapStorefrontProducts(rows: StorefrontProductRow[]): StorefrontProduct[] {
  const groups = new Map<string, StorefrontProduct>();
  for (const row of rows) {
    const price = Number(row.precio); const stock = Number(row.stock);
    if (!row.id || !row.nombre || !Number.isFinite(price) || price < 0 || !Number.isFinite(stock) || stock <= 0) continue;
    const brand = String(row.marca || '').trim();
    const model = String(row.modelo || '').trim();
    const color = String(row.color || '').trim();
    const category = String(row.categoria || row.tipo || 'Accesorios').trim();
    const groupKey = [brand, model || row.nombre, color].join('|').toLocaleLowerCase('es');
    let product = groups.get(groupKey);
    if (!product) {
      product = {
        id: groupKey, name: String(row.nombre).trim(), brand, model, category,
        type: String(row.tipo || '').trim(), color, gender: String(row.genero || '').trim(),
        price, stock: 0, image: storefrontImage(row),
        description: String(row.descripcion || '').trim(),
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
        variants: [],
      };
      groups.set(groupKey, product);
    }
    product.price = Math.min(product.price, price);
    product.stock += stock;
    product.variants.push({
      id: String(row.id), sku: String(row.sku || ''), size: String(row.talla || ''),
      color, stock, price,
    });
    if (!product.image) product.image = storefrontImage(row);
    if (row.updated_at) {
      const updated = new Date(row.updated_at).toISOString();
      if (!product.updatedAt || updated > product.updatedAt) product.updatedAt = updated;
    }
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
}
export function createPublicStorefrontHandler(deps: PublicStorefrontDependencies) {
  const windows = new Map<string, { startedAt: number; count: number }>();
  return async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Vary', 'Authorization');
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ success: false, error: 'Método no permitido.' });
    }
    const config = deps.getConfig();
    const token = /^Bearer\s+([^\s]+)$/i.exec(req.get('authorization') || '')?.[1] || '';
    if (!config.token || config.token.length < 32 || !config.companyId || !validToken(token, config.token)) {
      return res.status(401).json({ success: false, error: 'No autorizado.' });
    }
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const window = windows.get(ip);
    if (window && now - window.startedAt < 60_000 && window.count >= 60) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ success: false, error: 'Demasiadas consultas. Intenta más tarde.' });
    }
    if (!window || now - window.startedAt >= 60_000) windows.set(ip, { startedAt: now, count: 1 });
    else window.count += 1;
    try {
      const tenant = await deps.findTenant(config.companyId);
      if (!tenant || tenant.companyId !== config.companyId || !allowedCompanyNames.has(normalizeCompany(tenant.companyName))) {
        return res.status(404).json({ success: false, error: 'Catálogo no disponible.' });
      }
      const connectionString = await deps.getConnectionString(tenant);
      const rows = await deps.loadProductRows(tenant, connectionString);
      const products = mapStorefrontProducts(rows);
      return res.status(200).json({
        success: true, company: 'MAKD SHOP', currency: 'USD',
        count: products.length, updatedAt: new Date().toISOString(), products,
      });
    } catch {
      return res.status(503).json({ success: false, error: 'No se pudo consultar el catálogo.' });
    }
  };
}
export function createStorefrontImageHandler(deps: PublicStorefrontDependencies) {
  return async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    const config = deps.getConfig();
    const token = /^Bearer\s+([^\s]+)$/i.exec(req.get('authorization') || '')?.[1] || '';
    if (!config.token || !config.companyId || !validToken(token, config.token)) {
      return res.status(401).end();
    }
    const id = String(req.params.id || '');
    if (!imageIdPattern.test(id) || !deps.loadProductImage) return res.status(404).end();
    try {
      const tenant = await deps.findTenant(config.companyId);
      if (!tenant || tenant.companyId !== config.companyId || !allowedCompanyNames.has(normalizeCompany(tenant.companyName))) {
        return res.status(404).end();
      }
      const image = await deps.loadProductImage(tenant, await deps.getConnectionString(tenant), id);
      const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(image || '');
      if (!match || match[2].length > 4 * 1024 * 1024) return res.status(404).end();
      const bytes = Buffer.from(match[2], 'base64');
      const mime = match[1].toLowerCase();
      const validSignature = mime === 'image/jpeg' ? bytes.length > 3 && bytes.subarray(0, 3).equals(Buffer.from([255,216,255]))
        : mime === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
        : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
      if (!validSignature) return res.status(404).end();
      return res.status(200).type(mime).send(bytes);
    } catch {
      return res.status(503).end();
    }
  };
}

export function registerPublicStorefrontRoutes(app: Express, deps: PublicStorefrontDependencies): void {
  app.get('/api/public/storefront/catalog', createPublicStorefrontHandler(deps));
  app.get('/api/public/storefront/image/:id', createStorefrontImageHandler(deps));
}

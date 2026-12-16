import { hasOrderPickers, isOrderManufacturing } from '../../src/domain/orderProducts.ts';
import { productOrderLabel, type OrderCatalogProduct } from '../../src/domain/orderProducts.ts';

type Sql = (sql: TemplateStringsArray, ...values: any[]) => Promise<any[]>;

function rowValue(input: unknown, max: number) {
  return typeof input === 'string' ? input.trim().slice(0,max) : '';
}
function toProduct(row: any): OrderCatalogProduct {
  return { id:rowValue(row.id,100), name:rowValue(row.nombre,180), sku:rowValue(row.sku,100), presentation:rowValue(row.talla,40) };
}
export async function searchOrderProducts(sql:Sql, raw:unknown) {
  const term = rowValue(raw,80).normalize('NFKD').replace(/\p{M}/gu,'').toLocaleLowerCase('es').replace(/\s+/g,' ');
  if (term && (term.length < 2 || !/[\p{L}\p{N}]/u.test(term))) return [];
  const max=term ? 10 : 40;
  const rows = await sql`
    SELECT id,nombre,sku,talla FROM shoe_products AS p
    WHERE COALESCE((to_jsonb(p)->>'activo')::boolean, TRUE)
      AND COALESCE(clasificacion_inventario, '') NOT IN ('Materia prima','Productos en proceso')
      AND (${term} = '' OR strpos(translate(lower(concat_ws(' ', nombre, talla, sku)), 'áéíóúüñ','aeiouun'), ${term})>0)
    ORDER BY CASE WHEN lower(sku)=${term} THEN 0 ELSE 1 END, nombre,talla,id
    LIMIT ${max}`;
  return rows.map(toProduct).filter(product=>product.id && product.name);
}

export async function resolveCatalogOrderLines<T extends { productId:string; name:string; sku:string }>(sql: Sql, lines:T[]): Promise<T[] | null>{
  const ids=[...new Set(lines.map(line=>line.productId).filter(Boolean))];
  if(!ids.length) return lines;
  const rows=await sql`
    SELECT id,nombre,sku,talla FROM shoe_products AS p
    WHERE COALESCE((to_jsonb(p)->>'activo')::boolean, TRUE)
      AND COALESCE(clasificacion_inventario, '') NOT IN ('Materia prima','Productos en proceso')
      AND id = ANY(${ids}::text[])`;
  const products = new Map(rows.map(toProduct).map(product=>[product.id,product]));
  if(ids.some(id=>!products.get(id)?.name))return null;
  return lines.map(line=>{
    const product=products.get(line.productId);
    // Catalog identity is server-owned. Keep the order snapshot readable when a product is renamed.
    return product ? {...line, name:productOrderLabel({...product,sku:''}).slice(0,180), sku:product.sku} : line;
  });
}

export async function companyHasOrderPickers(scope:{companyId:string;industryTemplate:string}, sql: any):Promise<boolean> {
  if (hasOrderPickers(scope.companyId)) return true;
  if (!isOrderManufacturing(scope.industryTemplate) || !sql) return false;
  // Do not create the module here. An established order marks an already used workflow.
  const [table]=await sql`SELECT to_regclass('public.nexoss_customer_orders') AS present`;
  if(!table?.present) return false;
  const [activity]=await sql`SELECT EXISTS (SELECT 1 FROM public.nexoss_customer_orders) AS present`;
  return hasOrderPickers(scope.companyId,scope.industryTemplate,activity?.present===true);
}

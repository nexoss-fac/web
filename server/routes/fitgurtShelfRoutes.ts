import type { Express, Request, Response } from 'express';
import { FITGURT_SHELF_COMPANY, FITGURT_SHELF_HOME } from '../../src/domain/fitgurtShelfPilot.ts';
import type { TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';

const ids = ['prod-1795528667770', 'prod-1795398877643'] as const;
const customerId = 'sale-1796846943784-cliente';
const branchName = 'Super Home · San Félix';
type Sql = (strings: TemplateStringsArray, ...params: any[]) => Promise<any[]>;
const issues = ['ninguna','agotado','bajo','sin_precio','vence_pronto','exhibicion','no_listado'];
const actions = ['ninguna','reponer_anaquel','coordinar_pedido','revisar_precio','nueva_visita'];
const tri = ['si','no','no_confirmado'];

export function validateShelfReview(body: any, photosAllowed: boolean) {
  if (!body || typeof body !== 'object' || !ids.includes(body.productId) ||
    !Number.isInteger(body.units) || body.units < 0 || body.units > 99999 ||
    !tri.includes(body.backroom) || !tri.includes(body.promo) ||
    !['si','no','no_aplica'].includes(body.display) ||
    !issues.includes(body.issue) || !actions.includes(body.action) ||
    (body.units === 0 && (!['agotado','no_listado'].includes(body.issue) || body.action === 'ninguna')) ||
    (body.units > 0 && ['agotado','no_listado'].includes(body.issue))) return null;
  if (body.price !== null && (typeof body.price !== 'number' || !Number.isFinite(body.price) || body.price <= 0 || body.price > 9999999 || !['VES','USD'].includes(body.currency))) return null;
  if (body.action === 'ninguna' ? body.followUpDate != null : typeof body.followUpDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.followUpDate) || !Number.isFinite(Date.parse(body.followUpDate)) || new Date(body.followUpDate).toISOString().slice(0,10) !== body.followUpDate) return null;
  const photo = body.photo ?? null;
  if (photo !== null) {
    if (!photosAllowed || typeof photo !== 'string' || photo.length > 410000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo)) return null;
    const buf = Buffer.from(photo.split(',')[1], 'base64');
    if (buf.length < 4 || buf[0] !== 255 || buf[1] !== 216 || buf.at(-2) !== 255 || buf.at(-1) !== 217) return null;
  }
  return { productId:body.productId, units:body.units, backroom:body.units===0?body.backroom:'no_confirmado', promo:body.price===null?'no_confirmado':body.promo, display:body.display,
    issue:body.issue, action:body.action, followUpDate:body.followUpDate ?? null, price:body.price, currency:body.price===null?null:body.currency, photo };
}

async function schema(sql: Sql) {
  await sql`CREATE TABLE IF NOT EXISTS nexoss_shelf_home_visits (
    id uuid PRIMARY KEY, actor_uid text NOT NULL, branch_id text NOT NULL,
    reviews jsonb NOT NULL DEFAULT '{}'::jsonb, opened_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (branch_id = 'super-home-san-felix')
  )`;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function registerFitgurtShelfRoutes(app: Express, getSql: () => Sql | null) {
  const pilot = (req: Request, res: Response) => {
    res.set('Cache-Control','private, no-store');
    const t = (req as TenantAuthenticatedRequest).tenant;
    const admin = t?.role === 'owner' || t?.role === 'admin';
    const collector = t?.role === 'collector' && Boolean(t.platformUserId) && t.platformUserId === process.env.NEXOSS_FITGURT_SHELF_COLLECTOR_ID &&
      Boolean(t.collectorPermissions?.visitExecute && t.collectorPermissions?.shelfReview);
    if (!t || t.companyId !== FITGURT_SHELF_COMPANY || !(admin || collector)) {
      res.status(403).json({error:'No tienes acceso a Visitas de anaquel de Fitgurt.'});
      return null;
    }
    const sql = getSql();
    if (!sql) {res.status(503).json({error:'No se pudo conectar con Fitgurt.'}); return null;}
    return {t,sql,admin,photos:Boolean(admin || t.collectorPermissions?.shelfPhotos)};
  };
  const cat = async (sql: Sql) => {
    const contacts = await sql`SELECT nombre FROM business_contacts WHERE id = ${customerId} AND tipo = 'cliente' AND regexp_replace(documento,'[^0-9]','','g') = '505470574'`;
    const products = await sql`SELECT id,nombre FROM shoe_products WHERE id IN (${ids[0]},${ids[1]}) AND clasificacion_inventario='Productos terminados' ORDER BY nombre`;
    return contacts.length === 1 && products.length === ids.length ? products : null;
  };
  const base='/api/shelf-visits';
  app.get(base+'/availability', (req,res)=>{ if(pilot(req,res)) res.json({enabled:true}); });
  app.get(base, async (req, res) => {
    const c=pilot(req,res); if(!c)return;
    try {
      const products=await cat(c.sql); if(!products)return res.status(409).json({error:'No se encontró el cliente o el catálogo del piloto.'});
      await schema(c.sql);
      const visits=await c.sql`SELECT id,opened_at,closed_at,jsonb_object_length_safe.reviews_count AS reviews_count
         FROM nexoss_shelf_home_visits CROSS JOIN LATERAL (SELECT count(*)::int AS reviews_count FROM jsonb_object_keys(reviews)) jsonb_object_length_safe
         WHERE branch_id=${FITGURT_SHELF_HOME} AND (${c.admin} OR actor_uid=${c.t.uid}) ORDER BY opened_at DESC LIMIT 50`;
      return res.json({branch:{id:FITGURT_SHELF_HOME,name:branchName,address:'Av. Dalla Costa, San Félix'}, products, visits, canAttach:c.photos});
    } catch {return res.status(503).json({error:'No se pudieron cargar las visitas.'});}
  });
  app.post(base, async (req,res)=>{
    const c=pilot(req,res); if(!c)return;
    const id=String(req.body?.id||''); if(!uuid.test(id))return res.status(400).json({error:'Identificador de visita inválido.'});
    try {
      if(!await cat(c.sql))return res.status(409).json({error:'El piloto requiere un cliente y catálogo válidos.'});
      await schema(c.sql);
      const own=await c.sql`INSERT INTO nexoss_shelf_home_visits(id,actor_uid,branch_id) VALUES(${id},${c.t.uid},${FITGURT_SHELF_HOME})
        ON CONFLICT (id) DO UPDATE SET id=EXCLUDED.id WHERE nexoss_shelf_home_visits.actor_uid=EXCLUDED.actor_uid RETURNING id`;
      if(!own.length)return res.status(404).json({error:'Visita no disponible.'});
      return res.json({id});
    } catch {return res.status(503).json({error:'No se pudo abrir la visita. Puedes reintentar.'});}
  });
  app.get(base+'/:id',async(req,res)=>{
    const c=pilot(req,res); if(!c)return;
    if(!uuid.test(req.params.id))return res.status(404).json({error:'Visita no disponible.'});
    try {
      await schema(c.sql);
      const rows=await c.sql`SELECT id,closed_at,reviews,(actor_uid=${c.t.uid}) AS editable FROM nexoss_shelf_home_visits
        WHERE id=${req.params.id} AND branch_id=${FITGURT_SHELF_HOME} AND (${c.admin} OR actor_uid=${c.t.uid})`;
      if(!rows.length)return res.status(404).json({error:'Visita no disponible.'});
      if(!c.photos) for(const review of Object.values(rows[0].reviews) as any[]) delete review.photo;
      return res.json(rows[0]);
    } catch{return res.status(503).json({error:'No se pudo consultar la visita.'});}
  });
  app.put(base+'/:id/review',async(req,res)=>{
    const c=pilot(req,res); if(!c)return;
    const review=validateShelfReview(req.body,c.photos); if(!review||!uuid.test(req.params.id))return res.status(400).json({error:'Revisa los datos del producto, seguimiento y foto.'});
    try{
      const rows=await c.sql`UPDATE nexoss_shelf_home_visits
         SET reviews=jsonb_set(reviews,ARRAY[${review.productId}::text],${JSON.stringify(review)}::jsonb,true),updated_at=now()
         WHERE id=${req.params.id} AND actor_uid=${c.t.uid} AND branch_id=${FITGURT_SHELF_HOME} AND closed_at IS NULL RETURNING id`;
      return rows.length?res.json({ok:true}):res.status(409).json({error:'La visita está cerrada o no te pertenece.'});
    }catch{return res.status(503).json({error:'No se pudo guardar la revisión.'});}
  });
  app.post(base+'/:id/close',async(req,res)=>{
    const c=pilot(req,res); if(!c)return;
    if(!uuid.test(req.params.id))return res.status(404).json({error:'Visita no disponible.'});
    try{
      const rows=await c.sql`UPDATE nexoss_shelf_home_visits SET closed_at=COALESCE(closed_at,now()),updated_at=now()
        WHERE id=${req.params.id} AND actor_uid=${c.t.uid} AND branch_id=${FITGURT_SHELF_HOME} AND reviews ? ${ids[0]} AND reviews ? ${ids[1]}
        RETURNING closed_at`;
      return rows.length?res.json(rows[0]):res.status(409).json({error:'Completa las dos presentaciones antes de cerrar.'});
    }catch{return res.status(503).json({error:'No se pudo cerrar la visita.'});}
  });
}

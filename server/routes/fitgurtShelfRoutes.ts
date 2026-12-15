import type { Express, Request, Response } from 'express';
import { FITGURT_SHELF_COMPANY, FITGURT_SHELF_HOME } from '../../src/domain/fitgurtShelfPilot.ts';
import type { TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';

const ids = ['prod-1795528667770', 'prod-1795398877643'] as const;
const customerId = 'sale-1796846943784-cliente';
const branchName = 'Super Home · San Félix';
const branchAddress = 'Av. Dalla Costa, San Félix';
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
    closed_at timestamptz, discarded_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now()
  )`;
  await sql`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='nexoss_shelf_home_visits'::regclass AND conname='nexoss_shelf_home_visits_branch_id_check')
    THEN ALTER TABLE nexoss_shelf_home_visits DROP CONSTRAINT IF EXISTS nexoss_shelf_home_visits_branch_id_check;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='nexoss_shelf_home_visits'::regclass AND attname='discarded_at' AND NOT attisdropped)
    THEN ALTER TABLE nexoss_shelf_home_visits ADD COLUMN IF NOT EXISTS discarded_at timestamptz;
    END IF;
  END $$`;
  await sql`CREATE TABLE IF NOT EXISTS nexoss_shelf_branches (
    id text PRIMARY KEY, contact_id text NOT NULL, name text NOT NULL, address text NOT NULL,
    address_key text NOT NULL, UNIQUE(contact_id, address_key)
  )`;
  await sql`INSERT INTO nexoss_shelf_branches(id,contact_id,name,address,address_key)
    VALUES(${FITGURT_SHELF_HOME},${customerId},${branchName},${branchAddress},'avdallacostasanfelix')
    ON CONFLICT DO NOTHING`;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeShelfBranch(body: any) {
  const name = typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
  const address = typeof body?.address === 'string' ? body.address.trim().replace(/\s+/g, ' ') : '';
  const contactId = typeof body?.contactId === 'string' ? body.contactId.trim() : '';
  if (!contactId || contactId.length > 64 || !name || name.length > 120 || !address || address.length > 240) return null;
  return {contactId, name, address, addressKey:address.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')};
}

export function registerFitgurtShelfRoutes(app: Express, getSql: () => Sql | null) {
  const access = (req: Request, res: Response) => {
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
  const cat = (sql: Sql) => sql`SELECT id,nombre FROM shoe_products WHERE id IN (${ids[0]},${ids[1]}) AND clasificacion_inventario='Productos terminados' ORDER BY nombre`;
  const base='/api/shelf-visits';
  app.get(base+'/availability', (req,res)=>{ if(access(req,res)) res.json({enabled:true}); });
  app.get(base, async (req, res) => {
    const c=access(req,res); if(!c)return;
    try {
      const products=await cat(c.sql); if(products.length!==ids.length)return res.status(409).json({error:'No se encontraron las presentaciones de Fitgurt.'});
      await schema(c.sql);
      const branches=await c.sql`SELECT b.id,b.contact_id,b.name,b.address FROM nexoss_shelf_branches b
        JOIN business_contacts bc ON bc.id=b.contact_id AND bc.tipo='cliente' ORDER BY b.name`;
      const visits=await c.sql`SELECT v.id,v.branch_id,b.name AS branch_name,v.opened_at,v.closed_at,counts.reviews_count
         FROM nexoss_shelf_home_visits v JOIN nexoss_shelf_branches b ON v.branch_id=b.id
         CROSS JOIN LATERAL (SELECT count(*)::int AS reviews_count FROM jsonb_object_keys(v.reviews)) counts
         WHERE v.discarded_at IS NULL AND (${c.admin} OR v.actor_uid=${c.t.uid}) ORDER BY v.opened_at DESC LIMIT 50`;
      return res.json({branches, products, visits, canAttach:c.photos, canAddBranch:c.admin});
    } catch {return res.status(503).json({error:'No se pudieron cargar las visitas.'});}
  });
  app.get(base+'/clients', async(req,res)=>{
    const c=access(req,res); if(!c)return;
    if(!c.admin)return res.status(403).json({error:'Solo Administración puede agregar sucursales.'});
    const q=String(req.query.q??'').trim().slice(0,100);
    if(q.length<2)return res.json({clients:[]});
    try {
      const clients=await c.sql`SELECT id,nombre,direccion FROM business_contacts
        WHERE tipo='cliente' AND strpos(lower(nombre),lower(${q}))>0 ORDER BY nombre,id LIMIT 25`;
      return res.json({clients});
    } catch {return res.status(503).json({error:'No se pudieron buscar los clientes.'});}
  });
  app.post(base+'/branches', async(req,res)=>{
    const c=access(req,res); if(!c)return;
    if(!c.admin)return res.status(403).json({error:'Solo Administración puede agregar sucursales.'});
    const input=normalizeShelfBranch(req.body);
    if(!input?.addressKey)return res.status(400).json({error:'Elige un cliente e indica el nombre y la dirección de la sucursal.'});
    try {
      await schema(c.sql);
      const rows=await c.sql`INSERT INTO nexoss_shelf_branches(id,contact_id,name,address,address_key)
        SELECT gen_random_uuid()::text,id,${input.name},${input.address},${input.addressKey} FROM business_contacts WHERE id=${input.contactId} AND tipo='cliente'
        ON CONFLICT(contact_id,address_key) DO UPDATE SET address_key=EXCLUDED.address_key RETURNING id`;
      return rows.length?res.json(rows[0]):res.status(404).json({error:'Cliente no encontrado en Fitgurt.'});
    } catch {return res.status(503).json({error:'No se pudo agregar la sucursal.'});}
  });
  app.post(base, async (req,res)=>{
    const c=access(req,res); if(!c)return;
    const id=String(req.body?.id||''), branchId=String(req.body?.branchId||'');
    if(!uuid.test(id)||!(branchId===FITGURT_SHELF_HOME||uuid.test(branchId)))return res.status(400).json({error:'Elige una sucursal válida.'});
    try {
      if((await cat(c.sql)).length!==ids.length)return res.status(409).json({error:'No se encontraron las presentaciones de Fitgurt.'});
      await schema(c.sql);
      const own=await c.sql`INSERT INTO nexoss_shelf_home_visits(id,actor_uid,branch_id)
        SELECT ${id},${c.t.uid},b.id FROM nexoss_shelf_branches b
        JOIN business_contacts bc ON bc.id=b.contact_id AND bc.tipo='cliente' WHERE b.id=${branchId}
        ON CONFLICT (id) DO UPDATE SET id=EXCLUDED.id WHERE nexoss_shelf_home_visits.actor_uid=EXCLUDED.actor_uid
          AND nexoss_shelf_home_visits.branch_id=EXCLUDED.branch_id AND nexoss_shelf_home_visits.discarded_at IS NULL RETURNING id`;
      if(!own.length)return res.status(404).json({error:'Visita o sucursal no disponible.'});
      return res.json({id});
    } catch {return res.status(503).json({error:'No se pudo abrir la visita. Puedes reintentar.'});}
  });
  app.get(base+'/:id',async(req,res)=>{
    const c=access(req,res); if(!c)return;
    if(!uuid.test(req.params.id))return res.status(404).json({error:'Visita no disponible.'});
    try {
      await schema(c.sql);
      const rows=await c.sql`SELECT v.id,v.opened_at,v.closed_at,v.reviews,b.name AS branch_name,(v.actor_uid=${c.t.uid}) AS editable
        FROM nexoss_shelf_home_visits v JOIN nexoss_shelf_branches b ON v.branch_id=b.id
        WHERE v.id=${req.params.id} AND v.discarded_at IS NULL AND (${c.admin} OR v.actor_uid=${c.t.uid})`;
      if(!rows.length)return res.status(404).json({error:'Visita no disponible.'});
      if(!c.photos) for(const review of Object.values(rows[0].reviews) as any[]) delete review.photo;
      return res.json(rows[0]);
    } catch{return res.status(503).json({error:'No se pudo consultar la visita.'});}
  });
  app.put(base+'/:id/review',async(req,res)=>{
    const c=access(req,res); if(!c)return;
    const review=validateShelfReview(req.body,c.photos); if(!review||!uuid.test(req.params.id))return res.status(400).json({error:'Revisa los datos del producto, seguimiento y foto.'});
    try{
      await schema(c.sql);
      const rows=await c.sql`UPDATE nexoss_shelf_home_visits
         SET reviews=jsonb_set(reviews,ARRAY[${review.productId}::text],CASE WHEN ${c.photos} THEN ${JSON.stringify(review)}::jsonb
           ELSE ${JSON.stringify(review)}::jsonb || jsonb_build_object('photo', reviews -> ${review.productId}::text -> 'photo')
           END,true),updated_at=now()
         WHERE id=${req.params.id} AND actor_uid=${c.t.uid} AND closed_at IS NULL AND discarded_at IS NULL RETURNING id`;
      return rows.length?res.json({ok:true}):res.status(409).json({error:'La visita está cerrada o no te pertenece.'});
    }catch{return res.status(503).json({error:'No se pudo guardar la revisión.'});}
  });
  app.delete(base+'/:id',async(req,res)=>{
    const c=access(req,res); if(!c)return;
    if(!uuid.test(req.params.id))return res.status(404).json({error:'Visita no disponible.'});
    try{
      await schema(c.sql);
      const rows=await c.sql`UPDATE nexoss_shelf_home_visits
        SET discarded_at=COALESCE(discarded_at,now()),updated_at=now()
        WHERE id=${req.params.id} AND actor_uid=${c.t.uid} AND closed_at IS NULL RETURNING id`;
      return rows.length?res.json({ok:true}):res.status(409).json({error:'Solo puedes descartar tus visitas en borrador.'});
    }catch{return res.status(503).json({error:'No se pudo descartar el borrador.'});}
  });
  app.post(base+'/:id/close',async(req,res)=>{
    const c=access(req,res); if(!c)return;
    if(!uuid.test(req.params.id))return res.status(404).json({error:'Visita no disponible.'});
    try{
      await schema(c.sql);
      const rows=await c.sql`UPDATE nexoss_shelf_home_visits SET closed_at=COALESCE(closed_at,now()),updated_at=now()
        WHERE id=${req.params.id} AND actor_uid=${c.t.uid} AND discarded_at IS NULL AND reviews ? ${ids[0]} AND reviews ? ${ids[1]}
        RETURNING closed_at`;
      return rows.length?res.json(rows[0]):res.status(409).json({error:'Completa las dos presentaciones antes de cerrar.'});
    }catch{return res.status(503).json({error:'No se pudo cerrar la visita.'});}
  });
}

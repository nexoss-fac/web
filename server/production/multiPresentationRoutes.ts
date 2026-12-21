import type { Express, Request, Response } from 'express';
import { getNeonSql, initDatabaseSchema, readTenantWorkspaceState } from '../db.ts';
import { logger } from '../logger.ts';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';
import { APPLY_BATCH, BATCH_SCHEMA, RECIPE_SCHEMA, RECTIFY_BATCH } from './multiPresentationSql.ts';

const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9._:-]{1,64}$/.test(id);
const uuid = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
const plain = (x: unknown, max: number) => typeof x === 'string' && !/[\x00-\x1f]/.test(x) && x.trim().length <= max ? x.trim() : null;
const date = (x: unknown): x is string => typeof x === 'string' && /^20\d\d-\d\d-\d\d$/.test(x) &&
  Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10) === x;
const today = () => new Date(Date.now() - 4*3600000).toISOString().slice(0,10);

function lines(raw: unknown, output: boolean): { id: string; quantity: number }[] | null {
  if (!Array.isArray(raw) || raw.length < (output ? 2 : 1) || raw.length > 40) return null;
  const seen = new Set<string>();
  const result = [];
  for (const line of raw) {
    if (!validId(line?.id) || seen.has(line.id) ||
        typeof line.quantity !== 'number' || !Number.isFinite(line.quantity) ||
        line.quantity <= 0 || line.quantity > 1e8 ||
        (output ? !Number.isInteger(line.quantity) : Number(line.quantity.toFixed(4)) !== line.quantity)) return null;
    seen.add(line.id);
    result.push({ id: line.id, quantity: line.quantity });
  }
  return result.sort((a,b)=>a.id.localeCompare(b.id));
}

export function parseMultiPresentation(body: any) {
  const materials = lines(body?.materials,false);
  const outputs = lines(body?.outputs,true);
  if (!materials || !outputs || materials.some(m => outputs.some(o => o.id === m.id))) return null;
  return { materials, outputs };
}

const ready = new WeakMap<object,Promise<unknown>>();
const root = '/api/production/multi-presentation';
async function rateFor(day:string) {
  const state=await readTenantWorkspaceState();
  const historical=(state?.historicalRates as Record<string,unknown>|undefined)?.[day];
  const rate=Number(historical || (day===today() ? state?.exchangeRate : undefined));
  return Number.isFinite(rate)&&rate>0 ? rate : null;
}

export function registerMultiPresentationRoutes(app: Express, deps = {
  sql: getNeonSql, init: initDatabaseSchema, rate: rateFor,
}) {
  type Conn = NonNullable<ReturnType<typeof getNeonSql>>;
  type Tenant = NonNullable<ReturnType<typeof tenantStorageContext.getStore>>;
  const use = (fn: (req:Request,res:Response,sql:Conn,t:Tenant)=>Promise<unknown>) => async (req:Request,res:Response) => {
    const t = tenantStorageContext.getStore();
    if (!t || !['owner','admin'].includes(t.role) || !['food_manufacturing','manufacturing'].includes(t.industryTemplate)) {
      return res.status(403).json({error:'Producción requiere una empresa manufacturera y acceso administrativo.'});
    }
    const sql = deps.sql();
    if (!sql) return res.status(503).json({error:'La producción por presentaciones requiere la base de esta empresa.'});
    try {
      if (!ready.has(sql)) {
        const migration = (async()=> {
          await deps.init();
          // Use separate statements; table composite types must exist before CREATE FUNCTION.
          await sql.query(RECIPE_SCHEMA);
          await sql.query(BATCH_SCHEMA);
          await sql.query(APPLY_BATCH);
          await sql.query(RECTIFY_BATCH);
        })().catch(error=>{ready.delete(sql);throw error;});
        ready.set(sql,migration);
      }
      await ready.get(sql);
      return await fn(req,res,sql,t);
    } catch (e: any) {
      if (e?.code === 'P0001') return res.status(409).json({error: e.message});
      if (e?.code === '23505') return res.status(409).json({error:'Ya existe una receta o lote con ese identificador.'});
      logger.error('Producción por presentaciones: error de persistencia', {code:e?.code});
      return res.status(503).json({error:'No se confirmó el registro. Recarga Producción antes de intentar nuevamente.'});
    }
  };

  app.get(root,use(async (_req,res,sql,t)=>{
    const [recipes,batches]=await Promise.all([
      sql`SELECT id,name,data FROM production_multi_recipes WHERE company_id=${t.companyId} ORDER BY created_at DESC`,
      sql`SELECT id,recipe_id,batch_code,produced_on::text,expires_on::text,data,released_at,release_reference
        FROM production_multi_batches WHERE company_id=${t.companyId} ORDER BY produced_on DESC,created_at DESC`,
    ]);
    return res.json({recipes,batches});
  }));

  app.post(root+'/recipes',use(async (req,res,sql,t)=>{
    const id=req.body?.id;
    const name=plain(req.body?.name,120);
    const data=parseMultiPresentation(req.body);
    if (!uuid(id) || !name || !data) return res.status(400).json({error:'Indica nombre, insumos y al menos dos presentaciones distintas con unidades enteras.'});
    // Verify classifications from the authenticated company, not from browser inputs.
    const all=[...data.materials,...data.outputs].map(line=>line.id);
    const products=await sql`SELECT id,categoria,clasificacion_inventario FROM shoe_products WHERE id=ANY(${all}::text[])`;
    const byId=new Map(products.map(p=>[p.id,p]));
    if (data.materials.some(m=>!['Materia prima','Productos en proceso'].includes(byId.get(m.id)?.clasificacion_inventario)) ||
        data.outputs.some(m=>!byId.has(m.id) || ![byId.get(m.id)?.clasificacion_inventario,byId.get(m.id)?.categoria].includes('Productos terminados'))) {
      return res.status(400).json({error:'Selecciona insumos aptos y presentaciones terminadas del catálogo de esta empresa.'});
    }
    const [saved]=await sql`INSERT INTO production_multi_recipes (company_id,id,name,data)
      VALUES (${t.companyId},${id},${name},${JSON.stringify(data)}::jsonb)
      ON CONFLICT (company_id,id) DO UPDATE SET name=production_multi_recipes.name
      WHERE production_multi_recipes.name=EXCLUDED.name AND production_multi_recipes.data=EXCLUDED.data
      RETURNING id,name,data`;
    if (!saved) return res.status(409).json({error:'La solicitud no coincide con la receta ya guardada.'});
    return res.status(201).json(saved);
  }));

  app.post(root+'/batches',use(async (req,res,sql,t)=>{
    const { id,recipeId,producedOn,expiresOn }=req.body??{};
    const code=plain(req.body?.code,80)?.toUpperCase();
    const notes=plain(req.body?.notes??'',700);
    const data=parseMultiPresentation(req.body);
    if (!uuid(id) || !uuid(recipeId) || !code || !/^MP-[A-Z0-9-]+$/.test(code) || !date(producedOn) ||
      producedOn>today() || (expiresOn!=='' && (!date(expiresOn) || expiresOn<producedOn)) || notes===null || !data) {
      return res.status(400).json({error:'Revisa las fechas, el código MP-, los insumos y las unidades envasadas.'});
    }
    const [row]=await sql`SELECT nexoss_apply_multi_batch(${t.companyId},${id}::uuid,${t.uid},
      ${t.uid},${await deps.rate(producedOn)},${JSON.stringify({recipeId,producedOn,expiresOn,code,notes,...data})}::jsonb,false) AS batch`;
    return res.status(201).json(row.batch);
  }));

  app.post(root+'/batches/:id/rectify-consumption',use(async (req,res,sql,t)=>{
    if (t.role!=='owner') return res.status(403).json({error:'Solo la persona propietaria puede rectificar el consumo.'});
    const {operationId,changes}=req.body??{};
    const reason=plain(req.body?.reason,300);
    const validQty=(x:unknown):x is number=>typeof x==='number' && Number.isFinite(x) &&
      x>0 && x<=1e8 && Number(x.toFixed(4))===x;
    if (!uuid(req.params.id) || !uuid(operationId) || !reason ||
      !Array.isArray(changes) || changes.length<1 || changes.length>40 ||
      changes.some(c=>!validId(c?.id) || !validQty(c.before) || !validQty(c.after) || c.after>=c.before) ||
      new Set(changes.map(c=>c.id)).size!==changes.length) {
      return res.status(400).json({error:'Indica el motivo y los consumos que deben disminuir.'});
    }
    const normalized=changes.map(({id,before,after})=>({id,before,after})).sort((a,b)=>a.id.localeCompare(b.id));
    const [row]=await sql`SELECT nexoss_rectify_multi_batch(${t.companyId},${req.params.id}::uuid,
      ${t.uid},${operationId}::uuid,${JSON.stringify({reason,changes:normalized})}::jsonb) AS batch`;
    return res.json(row.batch);
  }));

  app.post(root+'/batches/:id/release',use(async (req,res,sql,t)=>{
    const id=req.params.id;
    const reference=plain(req.body?.reference,300);
    const expiresOn=req.body?.expiresOn;
    if (t.role!=='owner') return res.status(403).json({error:'Solo la persona propietaria puede registrar la liberación.'});
    if (!uuid(id) || !reference || !date(expiresOn) || req.body?.technicalApproval!==true) return res.status(400).json({error:'Confirma la revisión técnica e indica su referencia.'});
    const [row]=await sql`SELECT nexoss_apply_multi_batch(${t.companyId},${id}::uuid,${t.uid},
      ${t.uid},${await deps.rate(today())},${JSON.stringify({reference,expiresOn})}::jsonb,true) AS batch`;
    return res.json(row.batch);
  }));
}

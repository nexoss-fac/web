export const RECIPE_SCHEMA = `CREATE TABLE IF NOT EXISTS production_multi_recipes (
  company_id text NOT NULL, id uuid NOT NULL, name text NOT NULL, data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id,id), UNIQUE (company_id,name)
)`;

export const BATCH_SCHEMA = `CREATE TABLE IF NOT EXISTS production_multi_batches (
  company_id text NOT NULL, id uuid NOT NULL, recipe_id uuid NOT NULL, batch_code text NOT NULL,
  produced_on date NOT NULL, expires_on date, request jsonb NOT NULL, data jsonb NOT NULL,
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  released_by text, released_at timestamptz, release_reference text,
  PRIMARY KEY (company_id,id), UNIQUE (company_id,batch_code),
  FOREIGN KEY (company_id,recipe_id) REFERENCES production_multi_recipes(company_id,id)
)`;

// A failure (insufficient stock, conflicting retry, or database write) aborts
// the entire statement. Finished stock is credited only by the release phase.
export const APPLY_BATCH = `CREATE OR REPLACE FUNCTION nexoss_apply_multi_batch(
  v_company text, v_id uuid, v_actor text, v_actor_label text, v_rate numeric,
  v_payload jsonb, v_release boolean
) RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  prior production_multi_batches%ROWTYPE;
  recipe production_multi_recipes%ROWTYPE;
  rec record;
  mat jsonb := '[]'::jsonb;
  outs jsonb := '[]'::jsonb;
  ops jsonb;
  track uuid;
  taken numeric;
  resulting numeric;
  total_cost numeric := 0;
  outcome jsonb;
BEGIN
  -- Same ordering for all product locks; serialize lifecycle transitions and
  -- code uniqueness inside this tenant, including retries with a new UUID.
  PERFORM pg_advisory_xact_lock(hashtext('nexoss:multi-batch:' || v_company));
  SELECT * INTO prior FROM production_multi_batches WHERE company_id=v_company AND id=v_id FOR UPDATE;
  IF v_release THEN
    IF prior.id IS NULL THEN RAISE EXCEPTION 'No se encontró el lote.' USING ERRCODE='P0001'; END IF;
    IF prior.released_at IS NOT NULL THEN
      IF prior.release_reference IS DISTINCT FROM v_payload->>'reference' OR prior.expires_on IS DISTINCT FROM (v_payload->>'expiresOn')::date THEN
        RAISE EXCEPTION 'Este lote ya se liberó con otra referencia.' USING ERRCODE='P0001';
      END IF;
      RETURN to_jsonb(prior);
    END IF;
    IF (v_payload->>'expiresOn')::date < GREATEST(prior.produced_on,(now() AT TIME ZONE 'America/Caracas')::date) THEN
      RAISE EXCEPTION 'El lote requiere un vencimiento vigente para liberarse.' USING ERRCODE='P0001';
    END IF;
    ops := prior.data->'outputs';
  ELSE
    IF prior.id IS NOT NULL THEN
      IF prior.request IS DISTINCT FROM v_payload THEN
        RAISE EXCEPTION 'La solicitud del lote no coincide con la original.' USING ERRCODE='P0001';
      END IF;
      RETURN to_jsonb(prior);
    END IF;
    IF EXISTS (SELECT 1 FROM production_multi_batches WHERE company_id=v_company AND batch_code=v_payload->>'code') THEN
      RAISE EXCEPTION 'El código de lote ya está registrado.' USING ERRCODE='P0001';
    END IF;
    SELECT * INTO recipe FROM production_multi_recipes WHERE company_id=v_company AND id=(v_payload->>'recipeId')::uuid;
    IF recipe.id IS NULL THEN RAISE EXCEPTION 'No se encontró la receta en esta empresa.' USING ERRCODE='P0001'; END IF;
    IF (SELECT array_agg(x->>'id' ORDER BY x->>'id') FROM jsonb_array_elements(recipe.data->'materials') x)
       IS DISTINCT FROM (SELECT array_agg(x->>'id' ORDER BY x->>'id') FROM jsonb_array_elements(v_payload->'materials') x)
       OR (SELECT array_agg(x->>'id' ORDER BY x->>'id') FROM jsonb_array_elements(recipe.data->'outputs') x)
       IS DISTINCT FROM (SELECT array_agg(x->>'id' ORDER BY x->>'id') FROM jsonb_array_elements(v_payload->'outputs') x) THEN
      RAISE EXCEPTION 'Los insumos y las presentaciones deben coincidir con la receta.' USING ERRCODE='P0001';
    END IF;
    ops := (v_payload->'materials') || (v_payload->'outputs');
  END IF;

  FOR rec IN SELECT x->>'id' AS item_id, (x->>'quantity')::numeric AS qty,
      v_release OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_payload->'outputs') y WHERE y->>'id'=x->>'id') AS output,
      p.nombre,p.stock,p.sku,p.talla,p.marca,p.costo,p.categoria,p.clasificacion_inventario,p.id
    FROM jsonb_array_elements(ops) x
    JOIN public.shoe_products p ON p.id=x->>'id'
    ORDER BY p.id FOR UPDATE OF p
  LOOP
    track := gen_random_uuid();
    IF rec.qty <= 0 THEN RAISE EXCEPTION 'Cantidad inválida.' USING ERRCODE='P0001'; END IF;
    IF rec.output THEN
      IF rec.clasificacion_inventario IS DISTINCT FROM 'Productos terminados'
         AND rec.categoria IS DISTINCT FROM 'Productos terminados' THEN
        RAISE EXCEPTION 'La presentación % no es un producto terminado.', rec.nombre USING ERRCODE='P0001';
      END IF;
      outs := outs || jsonb_build_array(jsonb_build_object('id',rec.id,'name',rec.nombre,'quantity',rec.qty));
      IF NOT v_release THEN CONTINUE; END IF;
      taken := rec.qty;
    ELSE
      IF COALESCE(rec.clasificacion_inventario,'') NOT IN ('Materia prima','Productos en proceso') THEN
        RAISE EXCEPTION 'El insumo % no está clasificado para producción.',rec.nombre USING ERRCODE='P0001';
      END IF;
      IF rec.stock < rec.qty THEN
        RAISE EXCEPTION 'Existencia insuficiente de %.',rec.nombre USING ERRCODE='P0001';
      END IF;
      taken := -rec.qty;
      total_cost := total_cost + rec.qty * rec.costo;
      mat := mat || jsonb_build_array(jsonb_build_object('id',rec.id,'name',rec.nombre,'quantity',rec.qty,'costUsd',rec.costo));
    END IF;
    resulting := rec.stock + taken;
    UPDATE public.shoe_products SET stock=resulting, updated_at=clock_timestamp() WHERE id=rec.id;
    INSERT INTO public.manual_inventory_adjustments (id,product_id,actor_id,delta,movement)
    VALUES(track,rec.id,v_actor,taken,jsonb_strip_nulls(jsonb_build_object(
      'id',track,'producto_id',rec.id,'producto_nombre',rec.nombre,'sku',COALESCE(rec.sku,''),
      'talla',COALESCE(rec.talla,''),'marca',COALESCE(rec.marca,''),
      'tipo',CASE WHEN v_release THEN 'entrada' ELSE 'consumo_produccion' END,'cantidad',taken,
      'stock_anterior',rec.stock,'stock_nuevo',resulting,
      'origen','produccion','lote_id',v_id,'motivo',CASE WHEN v_release THEN 'Liberación lote ' || prior.batch_code
        ELSE 'Consumo producción lote ' || (v_payload->>'code') END,
      'fecha',clock_timestamp(),'usuario',v_actor_label,'costo_unitario_usd',rec.costo,
      'costo_unitario_bs',rec.costo*v_rate,'tasa_cambio',v_rate)));
  END LOOP;
  IF jsonb_array_length(mat)+jsonb_array_length(outs) <> jsonb_array_length(ops) THEN
    RAISE EXCEPTION 'Falta un insumo o presentación en el catálogo.' USING ERRCODE='P0001';
  END IF;
  IF v_release THEN
    -- First-time opening is a separate reconciliation. Only already tracked products
    -- acquire lot balances automatically on subsequent releases.
    IF to_regclass('public.sale_lot_inventory') IS NOT NULL THEN
      INSERT INTO sale_lot_inventory(company_id,batch_id,product_id,opening_units,available_units)
      SELECT v_company,v_id,o->>'id',(o->>'quantity')::integer,(o->>'quantity')::integer
      FROM jsonb_array_elements(outs) o
      WHERE EXISTS(SELECT 1 FROM sale_lot_inventory i WHERE i.company_id=v_company AND i.product_id=o->>'id');
    END IF;
    UPDATE production_multi_batches b SET released_by=v_actor,released_at=clock_timestamp(),
      release_reference=v_payload->>'reference',expires_on=(v_payload->>'expiresOn')::date WHERE company_id=v_company AND id=v_id RETURNING to_jsonb(b) INTO outcome;
  ELSE
    INSERT INTO production_multi_batches AS b (company_id,id,recipe_id,batch_code,produced_on,expires_on,request,data,created_by)
    VALUES(v_company,v_id,recipe.id,v_payload->>'code',(v_payload->>'producedOn')::date,
      NULLIF(v_payload->>'expiresOn','')::date,v_payload,
      jsonb_build_object('recipe',recipe.name,'materials',mat,'outputs',outs,'materialCostUsd',total_cost,
        'notes',v_payload->>'notes'),v_actor) RETURNING to_jsonb(b) INTO outcome;
  END IF;
  RETURN outcome;
END;
$$`;

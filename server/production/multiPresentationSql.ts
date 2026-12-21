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

// A correction reverses only overstated inputs. Original registration and its
// ledger entries remain intact for traceability and idempotent registration.
export const RECTIFY_BATCH = `CREATE OR REPLACE FUNCTION nexoss_rectify_multi_batch(
  v_company text, v_id uuid, v_actor text, v_operation uuid, v_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  prior production_multi_batches%ROWTYPE;
  history jsonb;
  previous jsonb;
  revised jsonb;
  rec record;
  track uuid;
  delta numeric;
  resulting numeric;
  n integer := 0;
  outcome jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('nexoss:multi-batch:' || v_company));
  SELECT * INTO prior FROM production_multi_batches WHERE company_id=v_company AND id=v_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró el lote.' USING ERRCODE='P0001'; END IF;
  history := COALESCE(prior.data->'rectifications','[]'::jsonb);
  SELECT x INTO previous FROM jsonb_array_elements(history) x WHERE x->>'id'=v_operation::text;
  IF FOUND THEN
    IF previous->'request' IS DISTINCT FROM v_payload OR previous->>'actor' IS DISTINCT FROM v_actor THEN
      RAISE EXCEPTION 'La rectificación no coincide con la original.' USING ERRCODE='P0001';
    END IF;
    RETURN to_jsonb(prior);
  END IF;
  IF prior.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'Solo se rectifican lotes retenidos.' USING ERRCODE='P0001';
  END IF;
  IF COALESCE(jsonb_array_length(prior.data->'presentationCosts'),0)>0 THEN
    RAISE EXCEPTION 'El lote ya tiene costos distribuidos; requiere una revisión contable.' USING ERRCODE='P0001';
  END IF;

  FOR rec IN SELECT p.*, m AS saved,
      (x->>'before')::numeric AS expected, (x->>'after')::numeric AS corrected
    FROM jsonb_array_elements(v_payload->'changes') x
    JOIN LATERAL jsonb_array_elements(prior.data->'materials') m ON m->>'id'=x->>'id'
    JOIN public.shoe_products p ON p.id=x->>'id'
    ORDER BY p.id FOR UPDATE OF p
  LOOP
    IF rec.expected IS DISTINCT FROM (rec.saved->>'quantity')::numeric OR
       rec.corrected<=0 OR rec.corrected>=rec.expected OR
       rec.clasificacion_inventario NOT IN ('Materia prima','Productos en proceso') OR rec.clasificacion_inventario IS NULL THEN
      RAISE EXCEPTION 'El consumo cambió o el insumo no admite la rectificación. Actualiza el lote.' USING ERRCODE='P0001';
    END IF;
    delta := rec.expected-rec.corrected;
    resulting := rec.stock+delta;
    track := gen_random_uuid();
    UPDATE public.shoe_products SET stock=resulting,updated_at=clock_timestamp() WHERE id=rec.id;
    INSERT INTO public.manual_inventory_adjustments(id,product_id,actor_id,delta,movement)
    VALUES(track,rec.id,v_actor,delta,jsonb_build_object(
      'id',track,'producto_id',rec.id,'producto_nombre',rec.nombre,'sku',COALESCE(rec.sku,''),
      'talla',COALESCE(rec.talla,''),'marca',COALESCE(rec.marca,''),
      'tipo','entrada','cantidad',delta,'stock_anterior',rec.stock,'stock_nuevo',resulting,
      'origen','produccion','lote_id',v_id,'rectificacion_id',v_operation,
      'motivo','Rectificación de consumo lote '||prior.batch_code,
      'fecha',clock_timestamp(),'usuario',v_actor,'costo_unitario_usd',(rec.saved->>'costUsd')::numeric));
    n := n+1;
  END LOOP;
  IF n=0 OR n<>jsonb_array_length(v_payload->'changes') THEN
    RAISE EXCEPTION 'No todos los insumos están vinculados al lote.' USING ERRCODE='P0001';
  END IF;
  SELECT jsonb_agg(CASE WHEN x IS NULL THEN m ELSE
    jsonb_set(m,'{quantity}',x->'after') END ORDER BY ord)
    INTO revised
    FROM jsonb_array_elements(prior.data->'materials') WITH ORDINALITY AS source(m,ord)
    LEFT JOIN jsonb_array_elements(v_payload->'changes') x ON x->>'id'=m->>'id';
  UPDATE production_multi_batches b SET data=prior.data || jsonb_build_object(
    'materials', revised, 'materialCostUsd', (
      SELECT sum((m->>'quantity')::numeric * (m->>'costUsd')::numeric)
      FROM jsonb_array_elements(revised) m
    ),
    'rectifications',history || jsonb_build_array(jsonb_build_object(
      'id',v_operation,'actor',v_actor,'at',clock_timestamp(),'request',v_payload))
  ) WHERE company_id=v_company AND id=v_id RETURNING to_jsonb(b) INTO outcome;
  RETURN outcome;
END;
$$`;

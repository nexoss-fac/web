import type { Express } from 'express';
import { logger } from '../logger.ts';
import { validateSaleTotals } from '../sales/saleTotals.ts';
import { applySaleToStore, pickUpdatableSaleFields, voidSaleInStore } from '../sales/localSales.ts';
import type { ServerStoreState } from '../../server.ts';
import { sendMail } from '../mail/mailer.ts';
import { buildSaleInvoicePdf, type InvoicePdfCompany } from '../sales/invoicePdf.ts';
import { tenantStorageContext } from '../multiempresa/companyAccess.ts';
import { BATCH_SCHEMA, RECIPE_SCHEMA } from '../production/multiPresentationSql.ts';
import { APPLY_INVOICE_LOTS, LOT_INVOICE_SCHEMA, OPEN_INVOICE_LOT, VOID_INVOICE_LOTS } from '../sales/lotInvoiceSql.ts';

function activeLotCompany() {
  const tenant = tenantStorageContext.getStore();
  if (!tenant || tenant.industryTemplate !== 'food_manufacturing') return null;
  const enabled = (process.env.NEXOSS_LOT_INVOICE_COMPANY_IDS || '').split(',').map(s => s.trim());
  return enabled.includes(tenant.companyId) ? tenant.companyId : null;
}

const lotSchemaReady = new WeakMap<object, Promise<void>>();
async function ensureLotSchema(sql: any) {
  if (!lotSchemaReady.has(sql)) {
    const pending = (async () => {
      for (const statement of [RECIPE_SCHEMA, BATCH_SCHEMA, LOT_INVOICE_SCHEMA, APPLY_INVOICE_LOTS, VOID_INVOICE_LOTS])
        await sql.query(statement);
    })().catch(error => { lotSchemaReady.delete(sql); throw error; });
    lotSchemaReady.set(sql, pending);
  }
  await lotSchemaReady.get(sql);
}


/** Lo que las rutas de ventas necesitan del servidor; se inyecta para poder probarlas sin disco ni Neon. */
export interface SalesRouteDeps {
  readServerStore: () => ServerStoreState | Promise<ServerStoreState>;
  writeServerStore: (state: ServerStoreState) => void | Promise<void>;
  readLocalSales: () => any[] | Promise<any[]>;
  getNeonSql: () => any;
  normalizeSales: (rows: any[]) => any[];
  updateSale: (id: string, updates: Record<string, unknown>) => Promise<unknown>;
  voidSale: (id: string, reason: string) => Promise<{ ok: boolean; items?: unknown }>;
  /** Se llama una sola vez cuando una venta NUEVA quedó guardada (no al reenviar una ya registrada). */
  onSaleRegistered?: (sale: any) => void;
  getCompanyProfile?: () => Promise<InvoicePdfCompany | null>;
}

export function registerSalesRoutes(app: Express, deps: SalesRouteDeps): void {
  const { readServerStore, writeServerStore, readLocalSales, getNeonSql, normalizeSales, updateSale, voidSale } = deps;

  app.get('/api/sales', async (req, res) => {
    const sql = getNeonSql();
    if (sql) {
      try {
        const rows = await sql`SELECT * FROM sales_transactions ORDER BY fecha DESC`;
        return res.json({ source: 'neon_postgres', data: normalizeSales(rows as any[]) });
      } catch (err) {
        logger.error('Neon sales fetch error, using local fallback:', err);
        if (process.env.NODE_ENV === 'production') return res.status(503).json({ error: 'No se pudieron cargar las ventas de esta empresa.' });
      }
    }
    const local = await readLocalSales();
    res.json({ source: 'local_file', data: local });
  });

  app.get('/api/sales/lot-options', async (_req, res) => {
    const company = activeLotCompany();
    const sql = getNeonSql();
    if (!company) return res.json({ enabled: false });
    if (!sql) return res.status(503).json({ error: 'No hay conexión con el inventario por lote.' });
    try {
      await ensureLotSchema(sql);
      const rows = await sql`SELECT i.batch_id::text AS id,b.batch_code AS code,i.product_id AS "productId",
        b.expires_on::text AS "expiresOn",b.released_at IS NOT NULL AS released,i.available_units AS "availableUnits"
        FROM sale_lot_inventory i JOIN production_multi_batches b ON b.company_id=i.company_id AND b.id=i.batch_id
        WHERE i.company_id=${company} ORDER BY b.expires_on,b.batch_code`;
      return res.json({ enabled:true, data:rows });
    } catch (error) {
      logger.error('No se pudo consultar la disponibilidad por lote:', error);
      return res.status(503).json({ error:'No se pudieron consultar los lotes. No confirmes la venta todavía.' });
    }
  });

  app.post('/api/sales/:id/email', async (req, res) => {
    const saleId = String(req.params.id || '').trim();
    const recipient = typeof req.body?.to === 'string' ? req.body.to.trim() : '';
    if (!saleId) return res.status(400).json({ sent: false, error: 'Factura inválida.' });
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(recipient)) {
      return res.status(400).json({ sent: false, error: 'Introduce un correo válido.' });
    }

    try {
      const sql = getNeonSql();
      let sale: any;
      if (sql) {
        const rows = await sql`SELECT * FROM sales_transactions WHERE id = ${saleId} LIMIT 1`;
        sale = rows.length ? normalizeSales(rows as any[])[0] : undefined;
      } else {
        const store = await readServerStore();
        sale = (store.sales || []).find((item: any) => String(item.id) === saleId);
      }
      if (!sale) return res.status(404).json({ sent: false, error: 'No se encontró la factura en esta empresa.' });
      if (sale.estado === 'anulada') return res.status(409).json({ sent: false, error: 'No se puede enviar una factura anulada.' });

      const company = await deps.getCompanyProfile?.() || {};
      const pdf = buildSaleInvoicePdf(sale, company);
      const companyName = company.tradeName || company.legalName || 'NEXOSS';
      const invoiceNumber = String(sale.numero_factura || sale.id);
      const escapeHtml = (value: string) => value.replace(/[&<>"]/g, (char) => {
        if (char === '&') return '&amp;';
        if (char === '<') return '&lt;';
        if (char === '>') return '&gt;';
        return '&quot;';
      });
      const escapedCompanyName = escapeHtml(companyName);
      const escapedInvoiceNumber = escapeHtml(invoiceNumber);
      const result = await sendMail({
        to: recipient,
        subject: `Factura ${invoiceNumber} - ${companyName}`,
        text: `Adjuntamos la factura ${invoiceNumber} emitida por ${companyName}. Gracias por su preferencia.`,
        html: `<div style="font-family:Arial,sans-serif;color:#172033;line-height:1.5"><h2>Factura ${escapedInvoiceNumber}</h2><p>Adjuntamos el comprobante de venta emitido por <strong>${escapedCompanyName}</strong>.</p><p>Gracias por su preferencia.</p></div>`,
        attachments: [{ filename: `Factura-${invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, '-')}.pdf`, content: pdf.toString('base64'), contentType: 'application/pdf' }],
      });

      if (sql) {
        try {
          await sql`CREATE TABLE IF NOT EXISTS nexoss_invoice_email_logs (
            id TEXT PRIMARY KEY,
            sale_id TEXT NOT NULL,
            recipient TEXT NOT NULL,
            status TEXT NOT NULL,
            provider TEXT,
            error TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )`;
          await sql`INSERT INTO nexoss_invoice_email_logs (id, sale_id, recipient, status, provider, error)
            VALUES (${`mail-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`}, ${saleId}, ${recipient},
              ${result.sent ? 'sent' : 'failed'}, ${result.provider}, ${result.error || null})`;
        } catch (logError) {
          logger.warn('[Facturas] No se pudo registrar el intento de correo:', logError);
        }
      }

      if (!result.sent) return res.status(502).json({ sent: false, error: result.error || 'El proveedor de correo no aceptó el envío.' });
      return res.json({ sent: true, recipient, provider: result.provider, invoiceNumber });
    } catch (error) {
      logger.error('[Facturas] Error preparando o enviando el PDF:', error);
      return res.status(500).json({ sent: false, error: 'No se pudo preparar o enviar la factura. Inténtalo nuevamente.' });
    }
  });

  app.post('/api/sales', async (req, res) => {
    const body = req.body;
    const s = body?.sale || body;
    if (!s || !s.id) {
      return res.status(400).json({ saved: false, error: 'Datos de venta inválidos' });
    }

    const sql = getNeonSql();
    const lotCompany = activeLotCompany();
    const hasSuppliedLots = Array.isArray(s.items) && s.items.some((i:any) => i && ('lotSelection' in Object(i) || 'confirmedLots' in Object(i)));
    if (!lotCompany && hasSuppliedLots) return res.status(400).json({ saved:false, error:'La facturación por lote no está activa en esta empresa.' });
    const traced = Boolean(lotCompany);
    if (traced && !sql) return res.status(503).json({ saved:false, error:'No hay conexión con el inventario por lote.' });
    if (traced && (s.estado || 'completada') !== 'completada') return res.status(400).json({ saved:false, error:'Estado de venta inválido.' });
    if (sql) {
      const invoiceNumber = String(s.numero_factura || '').trim();
      if (!invoiceNumber) return res.status(400).json({ saved: false, error: 'La factura debe tener un número de control.' });
      try {
        const duplicateInvoice = await sql`
          SELECT id FROM sales_transactions
          WHERE numero_factura = ${invoiceNumber} AND id <> ${String(s.id)}
          LIMIT 1
        `;
        if (duplicateInvoice.length) return res.status(409).json({ saved: false, error: 'Ese número de factura ya está registrado en esta empresa.' });
      } catch (error) {
        logger.error('No se pudo validar el número de factura en Neon:', error);
        return res.status(502).json({ saved: false, error: 'No se pudo verificar la numeración de la factura. No se registró la venta.' });
      }
    }

    const store = await readServerStore();

    // Una venta nueva no puede traer totales inventados por el navegador. Con
    // NEXOSS_SALE_TOTALS=warn solo se registra el aviso (útil al migrar datos viejos).
    const alreadyStored = store.sales.some((item: any) => String(item.id) === String(s.id));
    if (!alreadyStored && (s.estado || 'completada') === 'completada') {
      const totals = validateSaleTotals(s);
      if (!totals.ok) {
        logger.warn('[Venta] Totales inconsistentes:', s.id, totals.problems);
        if (process.env.NEXOSS_SALE_TOTALS !== 'warn') {
          return res.status(400).json({
            saved: false,
            error: 'Los totales de la venta no coinciden con el cálculo del servidor.',
            problems: totals.problems,
          });
        }
      }
    }

    // Una venta existente solo actualiza cobros; una nueva descuenta stock y suma pagos una vez.
    // Los reintentos del navegador no repiten esos efectos (ver server/sales/localSales.ts).
    let isNewSale = false;
    if (!traced) {
      ({isNewSale} = applySaleToStore(store, s, body?.updatedProducts, (product, previous, next) => {
        logger.debug(`[Venta] Stock descontado para ${product.nombre} (${product.talla}): ${previous} -> ${next}`);
      }));
      await writeServerStore(store);
    }

    let neonInserted = false;
    let canonicalItems = s.items;
    if (sql) {
      try {
        // El cliente reintenta hasta 3 veces si recibe un error. Por eso el stock de Neon
        // se descuenta según si la venta ya existe EN NEON (no en el JSON local), y la
        // venta + el stock se guardan en una sola transacción: o entra todo o no entra nada.
        if (traced) await ensureLotSchema(sql);
        const existing = await sql`SELECT items, numero_factura, estado FROM sales_transactions WHERE id = ${s.id} LIMIT 1`;
        if (existing.length > 0 && traced) {
          if (existing[0].numero_factura !== s.numero_factura || existing[0].estado === 'anulada') {
            return res.status(409).json({saved:false,error:'La referencia de venta ya está registrada con otro estado o número.'});
          }
          return res.json({saved:true,id:s.id,items:existing[0].items});
        }
        if (existing.length > 0) {
          await sql`
            UPDATE sales_transactions SET
              pagos = ${JSON.stringify(s.pagos || [])},
              total_positivo_inmediato_usd = ${s.total_positivo_inmediato_usd || 0},
              total_cashea_pendiente_usd = ${s.total_cashea_pendiente_usd || 0},
              estado_cashea = ${s.estado_cashea || 'sin_cashea'},
              estado = ${s.estado || 'completada'},
              fecha = ${s.fecha},
              notas = ${s.notas || ''}
            WHERE id = ${s.id}
          `;
        } else {
          const statements = [sql`
            INSERT INTO sales_transactions (
              id, numero_factura, cliente_nombre, cliente_apellido,
              cliente_rif, cliente_telefono, cliente_correo, cliente_direccion, orden_entrega, condicion_pago,
              subtotal_usd, descuento_usd, aplica_iva, porcentaje_iva, iva_monto_usd, total_usd, total_bs,
              costo_total_usd, ganancia_neta_usd, tasa_cambio, items, pagos,
              fecha, usuario, notas, estado,
              total_positivo_inmediato_usd, total_cashea_pendiente_usd, estado_cashea
            ) VALUES (
              ${s.id}, ${s.numero_factura}, ${s.cliente_nombre || ''}, ${s.cliente_apellido || ''},
              ${s.cliente_rif || null}, ${s.cliente_telefono || null}, ${s.cliente_correo || null},
              ${s.cliente_direccion || null}, ${s.orden_entrega || null}, ${s.condicion_pago || 'contado'},
              ${s.subtotal_usd}, ${s.descuento_usd || 0}, ${Boolean(s.aplica_iva)},
              ${s.porcentaje_iva || 0}, ${s.iva_monto_usd || 0}, ${s.total_usd}, ${s.total_bs},
              ${s.costo_total_usd || 0}, ${s.ganancia_neta_usd || 0}, ${s.tasa_cambio},
              ${JSON.stringify(s.items || [])}, ${JSON.stringify(s.pagos || [])},
              ${s.fecha}, ${s.usuario || 'Cajera'}, ${s.notas || ''},
              ${s.estado || 'completada'},
              ${s.total_positivo_inmediato_usd || 0}, ${s.total_cashea_pendiente_usd || 0},
              ${s.estado_cashea || 'sin_cashea'}
            )
          `];

          // Mantiene el directorio operativo de clientes de esta empresa sincronizado
          // con las facturas emitidas, sin mezclar datos entre empresas.
          const customerTaxId = String(s.cliente_rif || '').trim().toUpperCase();
          if (customerTaxId) {
            const customerName = [s.cliente_nombre, s.cliente_apellido].filter(Boolean).join(' ').trim() || 'Cliente';
            const customerContactId = `${String(s.id).slice(0, 48)}-cliente`;
            statements.push(sql`
              INSERT INTO business_contacts
                (id, tipo, documento, nombre, apellido, telefono, correo, created_at, updated_at)
              VALUES
                (${customerContactId}, 'cliente', ${customerTaxId}, ${customerName},
                 ${s.cliente_apellido || null}, ${s.cliente_telefono || null}, ${s.cliente_correo || null}, NOW(), NOW())
              ON CONFLICT (tipo, documento) DO UPDATE SET
                nombre = EXCLUDED.nombre,
                apellido = COALESCE(EXCLUDED.apellido, business_contacts.apellido),
                telefono = COALESCE(EXCLUDED.telefono, business_contacts.telefono),
                correo = COALESCE(EXCLUDED.correo, business_contacts.correo),
                updated_at = NOW()
            `);
          }

          if (!traced && Array.isArray(s.items)) {
            for (const item of s.items) {
              const qty = Math.max(1, Number(item.cantidad) || 1);
              const prodId = item.producto_id ? String(item.producto_id).trim() : '';
              const sku = item.sku ? String(item.sku).trim() : '';
              const nombre = item.nombre_producto ? String(item.nombre_producto).trim() : '';
              const talla = item.talla ? String(item.talla).trim() : '';
              statements.push(sql`
                UPDATE shoe_products
                SET stock = GREATEST(0, stock - ${qty})
                WHERE (id = ${prodId})
                   OR (${sku} != '' AND sku = ${sku})
                   OR (${nombre} != '' AND ${talla} != '' AND LOWER(nombre) = LOWER(${nombre}) AND talla = ${talla})
              `);
            }
          }

          if (!traced && Array.isArray(body?.updatedProducts)) {
            for (const fresh of body.updatedProducts) {
              if (!fresh.id) continue;
              const freshStock = Number(fresh.stock) || 0;
              const freshSku = fresh.sku ? String(fresh.sku).trim() : '';
              statements.push(sql`
                UPDATE shoe_products
                SET stock = ${freshStock}
                WHERE id = ${fresh.id}
                   OR (${freshSku} != '' AND sku = ${freshSku})
              `);
            }
          }

          if (traced) {
            statements.unshift(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'invoice:' + lotCompany + ':' + s.numero_factura},0))`);
            statements.push(sql`SELECT nexoss_apply_invoice_lots(${lotCompany},${s.id},(now() AT TIME ZONE 'America/Caracas')::date) AS items`);
          }
          const settled = await sql.transaction(statements);
          if (traced) canonicalItems = settled.at(-1)?.[0]?.items ?? s.items;
          neonInserted = true;
        }
      } catch (err) {
        // Antes se respondía saved:true aunque Neon fallara y los dos almacenes
        // quedaban distintos sin aviso. El cliente ya reintenta y muestra el error.
        if (traced) {
          const code = (err as {code?:string})?.code;
          if (code === '23505') {
            const [existing] = await sql`SELECT items, numero_factura, estado FROM sales_transactions WHERE id = ${s.id} LIMIT 1`.catch(()=>[]);
            if (existing?.numero_factura === s.numero_factura && existing.estado !== 'anulada') {
              return res.json({saved:true,id:s.id,items:existing.items});
            }
          }
          if (code === 'P0001') return res.status(409).json({saved:false,error:(err as Error).message});
          logger.error('Error saving traced sale:', err);
          return res.status(502).json({saved:false,error:'No se pudo confirmar la facturación por lote. Verifica antes de reintentar.'});
        }
        logger.error('Error saving sale to Neon:', err);
        return res.status(502).json({
          saved: false,
          error: 'La venta quedó en el servidor local, pero no pudo guardarse en Neon. Reintenta.',
        });
      }
    }

    if (traced && neonInserted) {
      s.items = canonicalItems;
      try {
        const savedStock = await sql`SELECT id,stock FROM shoe_products WHERE id=ANY(${canonicalItems.map((item:any)=>item.producto_id)}::text[])`;
        const latestStore = await readServerStore();
        applySaleToStore(latestStore,s,savedStock.map((p:any)=>({id:p.id,stock:Number(p.stock)})));
        await writeServerStore(latestStore);
      }
      catch (error) { logger.warn('Venta por lote confirmada; no se pudo actualizar su copia local:',error); }
    }

    // Avisa solo si la venta es nueva en el almacén local o en Neon: un reintento tras un fallo
    // de Neon sí avisa (el primer intento no avisó) y un reenvío de una venta ya guardada no.
    if (isNewSale || neonInserted) {
      try { deps.onSaleRegistered?.(s); } catch (error) { logger.warn('[Aviso] No se pudo preparar el aviso de venta:', error); }
    }
    res.json({ saved: true, id: s.id, ...(traced ? {items:canonicalItems} : {}) });
  });

  // Update Sale (e.g. modify sale date, payments, or cashea reconciliation)
  app.patch('/api/sales/:id', async (req, res) => {
    const { id } = req.params;
    const rawUpdates = req.body || {};
    const updates = pickUpdatableSaleFields(rawUpdates);
    // Status changes on a traced invoice must go through its atomic void operation.
    if ('estado' in updates && tenantStorageContext.getStore()?.industryTemplate === 'food_manufacturing') {
      const sql = getNeonSql();
      if (sql) {
        try {
          const [current] = await sql`SELECT estado FROM sales_transactions WHERE id=${id}
            AND EXISTS(SELECT 1 FROM jsonb_array_elements(items) i WHERE i ? 'confirmedLots')`;
          if (current && current.estado !== updates.estado) return res.status(409).json({success:false,error:'Usa Anular para devolver las unidades al lote original.'});
          if (current) delete updates.estado;
        } catch { return res.status(503).json({success:false,error:'No se pudo verificar el estado de la factura.'}); }
      }
    }
    const store = await readServerStore();
    const saleIndex = store.sales.findIndex((item: any) => item.id === id);
    if (saleIndex < 0) {
      if (!getNeonSql()) return res.status(404).json({ success: false, error: 'Venta no encontrada' });
      try {
        const updated = await updateSale(id, updates);
        return updated
          ? res.json({ success: true })
          : res.status(404).json({ success: false, error: 'Venta no encontrada o no hay campos actualizables.' });
      } catch (err) {
        logger.error('Error actualizando venta existente en Neon:', err);
        return res.status(502).json({ success: false, error: 'No se pudo guardar el cambio en Neon.' });
      }
    }
    if (saleIndex >= 0) {
      store.sales[saleIndex] = { ...store.sales[saleIndex], ...updates };
      await writeServerStore(store);

      const sql = getNeonSql();
      if (sql) {
        try {
          await updateSale(id, updates);
        } catch (err) {
          logger.error('Error updating sale in Neon:', err);
          // El cambio ya quedó en el almacén local; se avisa para que no parezca guardado en Neon.
          return res.status(502).json({
            success: false,
            localSaved: true,
            error: 'El cambio se guardó en este equipo, pero no pudo guardarse en Neon.',
            sale: store.sales[saleIndex],
          });
        }
      }
      return res.json({ success: true, sale: store.sales[saleIndex] });
    }
    res.status(404).json({ success: false, error: 'Venta no encontrada' });
  });

  app.post('/api/sales/:id/void', async (req, res) => {
    const { id } = req.params;
    const { motivo } = req.body || {};
    try {
      if (!getNeonSql()) {
        // Modo local-demo: anular sobre el almacenamiento JSON de la empresa.
        const store = await readServerStore();
        const outcome = voidSaleInStore(store, id, String(motivo || ''));
        if (outcome.status === 'not_found') return res.status(404).json({ success: false, error: 'Venta no encontrada.' });
        if (outcome.status === 'already_voided') return res.json({ success: true, id, items: [], alreadyVoided: true });
        await writeServerStore(store);
        return res.json({ success: true, id, items: outcome.restored });
      }
      const sql = getNeonSql();
      const tenant = tenantStorageContext.getStore();
      if (tenant?.industryTemplate === 'food_manufacturing') {
        const [traced] = await sql`SELECT 1 AS traced FROM sales_transactions WHERE id=${id}
          AND EXISTS(SELECT 1 FROM jsonb_array_elements(items) i WHERE i ? 'confirmedLots')`;
        if (traced) {
          await ensureLotSchema(sql);
          const [row] = await sql`SELECT nexoss_void_invoice_lots(${tenant.companyId},${id},${String(motivo || '')}) AS result`;
          if (!row?.result) return res.status(404).json({success:false,error:'Venta no encontrada.'});
          return res.json({success:true,id,...row.result});
        }
      }
      const result = await voidSale(id, motivo || '');
      if (!result.ok) {
        return res.status(404).json({ success: false, error: 'Venta no encontrada.' });
      }
      res.json({ success: true, id, items: result.items });
    } catch (err) {
      logger.error('Error anulando venta:', err);
      res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

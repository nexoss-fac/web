import { PAYMENT_METHOD_CORRECTION, PAYMENT_CORRECTION_AUDIT_SCHEMA, parsePaymentCorrection } from '../sales/paymentMethodCorrection.ts';
import { CASH_TO_POS_AUDIT_SCHEMA, CASH_TO_POS_CORRECTION, parseCashToPosCorrection } from '../sales/cashToPosCorrection.ts';
import { validatePointOfSaleReferences } from '../../src/domain/pointOfSaleReference.ts';
import { FITGURT_DELIVERY_COMPANY_ID, requestedFitgurtCreditTerm } from '../../src/domain/commercialDeliveryDate.ts';
import { INVOICE_CHECKOUT_UUID } from '../sales/invoiceCheckout.ts';
import { validateSaleTransfers } from '../../src/domain/saleBankTransfer.ts';
import type { Express } from 'express';
import { hasMakdCreditWorkspace } from '../../src/domain/makdCreditCompany.ts';
import { defaultInvoicePrintLayout, parseInvoicePrintLayout } from '../../src/domain/invoicePrintLayout.ts';
import { normalizeCompanyDocumentLogo } from '../../src/domain/companyDocumentBrand.ts';
import { tenantStorageContext, type TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { logger } from '../logger.ts';
import { validateSaleTotals } from '../sales/saleTotals.ts';
import { applySaleToStore, pickUpdatableSaleFields, voidSaleInStore } from '../sales/localSales.ts';
import type { ServerStoreState } from '../../server.ts';
import { readMailConfig, sendMail } from '../mail/mailer.ts';
import { buildSaleInvoicePdf, type InvoicePdfCompany } from '../sales/invoicePdf.ts';

/** Lo que las rutas de ventas necesitan del servidor; se inyecta para poder probarlas sin disco ni Neon. */
export interface SalesRouteDeps {
  readServerStore: () => ServerStoreState | Promise<ServerStoreState>;
  writeServerStore: (state: ServerStoreState, options?: { saleId?: string }) => void | Promise<void>;
  readLocalSales: () => any[] | Promise<any[]>;
  getNeonSql: () => any;
  normalizeSales: (rows: any[]) => any[];
  updateSale: (id: string, updates: Record<string, unknown>) => Promise<unknown>;
  voidSale: (id: string, reason: string) => Promise<{ ok: boolean; items?: unknown }>;
  /** Se llama una sola vez cuando una venta NUEVA quedó guardada (no al reenviar una ya registrada). */
  requireInvoiceCheckout?: boolean;
  onSaleRegistered?: (sale: any) => void;
  getCompanyProfile?: () => Promise<(InvoicePdfCompany & {logoUrl?:string}) | null>;
  initInvoicePrintSchema?: () => Promise<void>;
}

export function registerSalesRoutes(app: Express, deps: SalesRouteDeps): void {
  const { readServerStore, writeServerStore, readLocalSales, getNeonSql, normalizeSales, updateSale, voidSale } = deps;

  app.get('/api/company/invoice-layout', async (req, res) => {
    res.set('Cache-Control','private, no-store');
    const tenant=(req as TenantAuthenticatedRequest).tenant;
    if(!tenant?.uid||!['owner','admin','cashier','supervisor'].includes(tenant.role))return res.status(403).json({error:'No tienes acceso al formato de impresión.'});
    try{
      const sql=getNeonSql();
      if(sql)await deps.initInvoicePrintSchema?.();
      const [stored]=sql?await sql`SELECT layout FROM sales_invoice_print_settings WHERE company_id=${tenant.companyId}`:[];
      const p=await deps.getCompanyProfile?.();
      return res.json({companyId:tenant.companyId,layout:parseInvoicePrintLayout(stored?.layout)??defaultInvoicePrintLayout(),
        brand:{legalName:p?.legalName||'',tradeName:p?.tradeName||'',taxId:p?.taxId||'',address:p?.address||p?.mainBranchAddress||'',logoUrl:normalizeCompanyDocumentLogo(p?.logoUrl)}});
    }catch{return res.status(503).json({error:'No se pudo consultar el formato de factura de esta empresa.'});}
  });
  app.put('/api/company/invoice-layout', async (req,res)=>{
    const tenant=(req as TenantAuthenticatedRequest).tenant;
    if(!tenant?.uid||!['owner','admin'].includes(tenant.role))return res.status(403).json({error:'Solo Administración puede guardar el formato de factura.'});
    const layout=parseInvoicePrintLayout(req.body);
    if(!layout)return res.status(400).json({error:'Elige un formato válido y márgenes de 5 a 30 mm.'});
    try{
      const sql=getNeonSql();
      if(!sql)return res.status(503).json({error:'El almacenamiento de esta empresa no está disponible.'});
      await deps.initInvoicePrintSchema?.();
      await sql`INSERT INTO sales_invoice_print_settings(company_id,layout) VALUES (${tenant.companyId},${JSON.stringify(layout)}::jsonb)
        ON CONFLICT(company_id) DO UPDATE SET layout=EXCLUDED.layout,updated_at=now()`;
      return res.json({companyId:tenant.companyId,layout});
    }catch{return res.status(503).json({error:'No se pudo guardar el formato de factura.'});}
  });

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
      }, readMailConfig(process.env, 'invoices'));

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
    const managedCheckout = deps.requireInvoiceCheckout === true;
    const tenant = tenantStorageContext.getStore();
    const invoicePrefix = tenant?.companyId === FITGURT_DELIVERY_COMPANY_ID ? 'MN' : 'MK';
    const shortTerm = requestedFitgurtCreditTerm(tenant?.companyId, s.condicion_pago, s.plazo_credito_dias);
    if (shortTerm === undefined) return res.status(400).json({ saved: false, error: 'El plazo elegido solo está disponible para facturas de Fitgurt a crédito.' });
    if (shortTerm === 7) {
      if (!sql || !managedCheckout || !deps.initInvoicePrintSchema) return res.status(503).json({ saved: false, error: 'No se pudo validar el plazo de la factura.' });
      try { await deps.initInvoicePrintSchema(); }
      catch { return res.status(503).json({ saved: false, error: 'No se pudo preparar el plazo de la factura.' }); }
    }
    if (shortTerm === null) delete s.plazo_credito_dias;
    const requestedNumber = String(s.numero_factura || '').trim();
    const alreadyIssued = async () => {
      const [row] = await sql`SELECT * FROM sales_transactions WHERE id = ${String(s.id)} LIMIT 1`;
      return row ? normalizeSales([row])[0] : null;
    };
    const replyAlreadyIssued = (sale: any) => {
      if (requestedNumber && requestedNumber !== sale.numero_factura) {
        return res.status(409).json({ saved: false, error: 'Esta venta ya se emitió con otro número. Revisa Historial.' });
      }
      return res.json({ saved: true, id: sale.id, numero_factura: sale.numero_factura, sale, alreadySaved: true });
    };
    if (managedCheckout && !sql) return res.status(503).json({ saved: false, error: 'No se puede emitir sin conexión a la base de la empresa.' });
    if (sql) {
      try {
        if (managedCheckout) {
          if (!INVOICE_CHECKOUT_UUID.test(String(s.id))) return res.status(409).json({ saved: false, error: 'Actualiza Facturación antes de emitir.' });
          const issued = await alreadyIssued();
          if (issued) return replyAlreadyIssued(issued);
          if (requestedNumber && !new RegExp('^' + invoicePrefix + '-[0-9]{6,}$').test(requestedNumber)) {
            return res.status(409).json({ saved: false, error: 'El número no corresponde a esta empresa. Revisa Facturación.' });
          }
        } else {
          if (!requestedNumber) return res.status(400).json({ saved: false, error: 'La factura debe tener un número de control.' });
          const duplicateInvoice = await sql`
            SELECT id FROM sales_transactions WHERE numero_factura = ${requestedNumber} AND id <> ${String(s.id)} LIMIT 1
          `;
          if (duplicateInvoice.length) return res.status(409).json({ saved: false, error: 'Ese número de factura ya está registrado en esta empresa.' });
        }
      } catch (error) {
        logger.error('No se pudo validar el número de factura en Neon:', error);
        return res.status(502).json({ saved: false, error: 'No se pudo verificar la numeración de la factura. No se registró la venta.' });
      }
    }

    const store = await readServerStore();

    // Una venta nueva no puede traer totales inventados por el navegador. Con
    // NEXOSS_SALE_TOTALS=warn solo se registra el aviso (útil al migrar datos viejos).
    const alreadyStored = store.sales.some((item: any) => String(item.id) === String(s.id));
    if ((managedCheckout || !alreadyStored) && (s.estado || 'completada') === 'completada') {
      const voucherError = validatePointOfSaleReferences(s.pagos);
      if (voucherError) return res.status(400).json({ saved: false, error: voucherError });
      const transferError = validateSaleTransfers(s.pagos, s.total_usd, s.tasa_cambio, s.condicion_pago);
      if (transferError) return res.status(400).json({ saved: false, error: transferError });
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
    const applyToSnapshot = () => applySaleToStore(store, s, managedCheckout ? undefined : body?.updatedProducts, (product, previous, next) => {
      logger.debug(`[Venta] Stock descontado para ${product.nombre} (${product.talla}): ${previous} -> ${next}`);
    });
    let isNewSale = false;
    if (!managedCheckout) {
      isNewSale = applyToSnapshot().isNewSale;
      await writeServerStore(store, { saleId: isNewSale ? String(s.id) : undefined });
    }

    let neonInserted = false;
    if (sql) {
      try {
        // El cliente reintenta hasta 3 veces si recibe un error. Por eso el stock de Neon
        // se descuenta según si la venta ya existe EN NEON (no en el JSON local), y la
        // venta + el stock se guardan en una sola transacción: o entra todo o no entra nada.
        const existing = await sql`SELECT 1 FROM sales_transactions WHERE id = ${s.id} LIMIT 1`;
        if (existing.length > 0) {
          if (managedCheckout) return replyAlreadyIssued(await alreadyIssued());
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
          // Number allocation and INSERT are one statement in the transaction.
          const numeral = managedCheckout
            ? sql`(SELECT invoice FROM nexoss_invoice_checkout(${invoicePrefix}, ${String(s.id)}, 'issue-direct', ${requestedNumber || null}))`
            : sql`${requestedNumber}`;
          const statements = [sql`
            INSERT INTO sales_transactions (
              id, numero_factura, cliente_nombre, cliente_apellido,
              cliente_rif, cliente_telefono, cliente_correo, cliente_direccion, orden_entrega, condicion_pago,
              subtotal_usd, descuento_usd, aplica_iva, porcentaje_iva, iva_monto_usd, total_usd, total_bs,
              costo_total_usd, ganancia_neta_usd, tasa_cambio, items, pagos,
              fecha, usuario, notas, estado,
              total_positivo_inmediato_usd, total_cashea_pendiente_usd, estado_cashea
            ) VALUES (
              ${s.id}, ${numeral}, ${s.cliente_nombre || ''}, ${s.cliente_apellido || ''},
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
            ) RETURNING numero_factura
          `];

          if (shortTerm === 7) {
            statements.push(sql`UPDATE sales_transactions SET plazo_credito_dias = ${shortTerm} WHERE id = ${s.id}`);
          }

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

          if (Array.isArray(s.items)) {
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

          if (!managedCheckout && Array.isArray(body?.updatedProducts)) {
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

          const result = await sql.transaction(statements);
          if (managedCheckout) s.numero_factura = result[0][0].numero_factura;
          neonInserted = true;
        }
      } catch (err) {
        if (managedCheckout) {
          // A concurrent/retried POST may have committed before this one
          // encountered its duplicate UUID. Its transaction rolls back.
          try {
            const issued = await alreadyIssued();
            if (issued) return replyAlreadyIssued(issued);
            const code = (err as {code?: string})?.code;
            if (code === 'P0101') {
              const canRecover = tenant?.role === 'owner' || tenant?.role === 'admin';
              const [hold] = canRecover ? await sql`
                SELECT checkout_invoice AS numero_factura, MD5(checkout_id) AS revision
                FROM invoice_sequences WHERE id = ${invoicePrefix} AND checkout_id IS NOT NULL
              ` : [];
              return res.status(409).json({
                saved: false, error: 'Hay un número reservado en una venta anterior. Revisa esa venta o la orden en Cashea antes de recuperar el número.',
                ...(hold ? { recovery: hold } : {}),
              });
            }
            if (code === 'P0103') return res.status(409).json({
              saved: false, error: 'NEXOSS no emitió la factura: el contador de Macizo no coincide con su historial. Concílialo antes de reintentar.',
            });
            if (code === 'P0102') return res.status(409).json({ saved: false, error: 'El borrador o su número anterior ya no está disponible. Revisa Historial antes de reintentar.', checkoutChanged: true });
          } catch (probeError) { logger.warn('[Venta] No se pudo confirmar el estado de la factura:', probeError); }
        }
        logger.error('Error saving sale to Neon:', err);
        return res.status(502).json({
          saved: false,
          error: managedCheckout
            ? 'No se confirmó la factura. Reintenta esta misma venta o revisa el historial antes de usar un número en Cashea.'
            : 'La venta quedó en el servidor local, pero no pudo guardarse en Neon. Reintenta.',
        });
      }
    }

    if (managedCheckout) {
      try {
        isNewSale = applyToSnapshot().isNewSale;
        await writeServerStore(store, { saleId: isNewSale ? String(s.id) : undefined });
      } catch (error) { logger.warn('Factura confirmada; no se actualizó la copia local:', error); }
    }

    // Avisa solo si la venta es nueva en el almacén local o en Neon: un reintento tras un fallo
    // de Neon sí avisa (el primer intento no avisó) y un reenvío de una venta ya guardada no.
    if (isNewSale || neonInserted) {
      try { deps.onSaleRegistered?.(s); } catch (error) { logger.warn('[Aviso] No se pudo preparar el aviso de venta:', error); }
    }
    res.json({ saved: true, id: s.id, numero_factura: s.numero_factura });
  });

  // Update Sale (e.g. modify sale date, payments, or cashea reconciliation)
  app.patch('/api/sales/:id', async (req, res) => {
    const { id } = req.params;
    const rawUpdates = req.body || {};
    const updates = pickUpdatableSaleFields(rawUpdates);
    // Confirm finance fields in the tenant database before mutating the
    // fallback snapshot; linked bank quotas cannot be replaced by an old client.
    const fields = ['pagos', 'total_positivo_inmediato_usd', 'total_cashea_pendiente_usd', 'estado_cashea', 'cashea_abonos'];
    const tenant = tenantStorageContext.getStore();
    const reconcileWrite = !!tenant && hasMakdCreditWorkspace(tenant.companyId, tenant.industryTemplate) && !!getNeonSql() && fields.some(key => Object.hasOwn(updates, key));
    if (reconcileWrite) {
      try {
        const ok = await updateSale(id, updates);
        if (!ok) return res.status(409).json({ success: false, error: 'La venta no existe o sus cuotas bancarias ya están vinculadas. Actualiza la conciliación.' });
        return res.json({ success: true });
      } catch (err) {
        logger.error('Error actualizando abonos o pagos:', err);
        return res.status(502).json({ success: false, error: 'No se confirmó el cambio en la base de datos.' });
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

  app.post('/api/sales/:id/correct-cash-to-pos', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    if (!tenant?.uid || !hasMakdCreditWorkspace(tenant.companyId, tenant.industryTemplate) ||
      !['owner','admin'].includes(tenant.role)) {
      return res.status(403).json({ success: false, error: 'Solo administración de MAKD Shop puede corregir este cobro.' });
    }
    const input = parseCashToPosCorrection(req.body);
    if (!input || !INVOICE_CHECKOUT_UUID.test(req.params.id)) {
      return res.status(400).json({ success: false, error: 'Indica el monto real en Bs, voucher y motivo.' });
    }
    try {
      const sql = getNeonSql();
      if (!sql) return res.status(503).json({ success:false,error:'No hay conexión con la base de MAKD Shop.' });
      const result = await sql.transaction([
        sql.query("SET LOCAL lock_timeout = '3s'", []),
        sql.query(CASH_TO_POS_AUDIT_SCHEMA, []),
        sql.query('LOCK TABLE sales_transactions, bank_reconciliations, cash_closures, accounting_entries, nexoss_workspace_state IN SHARE ROW EXCLUSIVE MODE', []),
        sql.query(CASH_TO_POS_CORRECTION, [req.params.id,input.paymentId,input.reference,input.amountBs,tenant.uid,input.reason]),
      ]);
      const corrected = result[3]?.[0];
      if (!corrected) return res.status(409).json({success:false,error:'No se corrigió el pago. Revisa el monto, fecha, voucher, cierre, conciliación y asiento o si ya fue corregido.'});
      return res.json({success:true,invoice:corrected.invoice,payment:corrected.after_payment});
    } catch (error) {
      logger.error('No se confirmó la corrección de pago:',error);
      return res.status(502).json({success:false,error:'No se confirmó el cambio. Revisa el historial antes de reintentar.'});
    }
  });

  app.post('/api/sales/:id/correct-payment-method', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    if (!tenant?.uid || !hasMakdCreditWorkspace(tenant.companyId, tenant.industryTemplate)
      || !['owner','admin'].includes(tenant.role)) {
      return res.status(403).json({success:false,error:'Solo administración de MAKD Shop puede corregir cobros.'});
    }
    const input = parsePaymentCorrection(req.body);
    if (!input || !INVOICE_CHECKOUT_UUID.test(req.params.id)) return res.status(400).json({success:false,error:'Selecciona un método distinto, monto, referencia si aplica y motivo.'});
    try {
      const sql = getNeonSql();
      if (!sql) return res.status(503).json({success:false,error:'Sin conexión a la base de MAKD Shop.'});
      const result = await sql.transaction([
        sql.query("SET LOCAL lock_timeout = '3s'", []),
        sql.query(PAYMENT_CORRECTION_AUDIT_SCHEMA, []),
        sql.query('LOCK TABLE sales_transactions, bank_reconciliations, cash_closures, accounting_entries, nexoss_workspace_state IN SHARE ROW EXCLUSIVE MODE', []),
        sql.query(PAYMENT_METHOD_CORRECTION, [req.params.id,input.paymentId,input.source,input.sourceCurrency,input.method,input.currency,input.amount,input.reference,input.bank,tenant.uid,input.reason]),
      ]);
      const corrected = result[3]?.[0];
      if (!corrected) return res.status(409).json({success:false,error:'No se corrigió. Revisa método, importe, referencia, saldo, cierre, conciliación, asiento o corrección previa.'});
      return res.json({success:true,invoice:corrected.invoice,payment:corrected.after_payment});
    } catch (error) {
      logger.error('No se confirmó la corrección de método de pago:',error);
      return res.status(502).json({success:false,error:'No se confirmó el cambio. Verifica el historial antes de reintentar.'});
    }
  });

  app.post('/api/sales/:id/rectify-unprinted', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    if (tenant?.companyId !== FITGURT_DELIVERY_COMPANY_ID || tenant.role !== 'owner' || !tenant.uid) {
      return res.status(403).json({ success: false, error: 'Esta rectificación es exclusiva del propietario de Macizo Natural.' });
    }
    const { invoice, reason, unprinted, rate } = req.body ?? {};
    if (!INVOICE_CHECKOUT_UUID.test(String(req.params.id)) || unprinted !== true
      || typeof invoice !== 'string' || !/^MN-[0-9]{6,9}$/.test(invoice)
      || typeof reason !== 'string' || reason.trim().length < 12 || reason.trim().length > 500
      || typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      return res.status(400).json({ success: false, error: 'Confirma que no se imprimió, el número autorizado, el motivo y la tasa.' });
    }

    try {
      const sql = getNeonSql();
      if (!sql) return res.status(503).json({ success: false, error: 'Sin conexión con la base de Macizo Natural.' });
      await deps.initInvoicePrintSchema?.();
      const [result] = await sql`SELECT * FROM nexoss_rectify_unprinted_mn(
        ${req.params.id}, ${invoice}, ${tenant.uid}, ${reason}, ${rate}
      )`;
      if (!result?.invoice) return res.status(502).json({ success: false, error: 'No se confirmó el reemplazo. Revisa el historial antes de reintentar.' });
      return res.json({ success: true, invoice: result.invoice, alreadySaved: result.already_saved });
    } catch (error) {
      if ((error as {code?: string})?.code === 'P0110') {
        return res.status(409).json({ success: false, error: (error as Error).message });
      }
      logger.error('No se confirmó la rectificación de factura:', error);
      return res.status(502).json({ success: false, error: 'No se confirmó el reemplazo. Revisa el historial antes de reintentar.' });
    }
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

import { allocateLandedFreight, freightDuplicateKey, normalizeLandedFreight, type LandedFreight } from '../../src/domain/purchaseLandedCost.ts';
import { randomUUID } from 'node:crypto';
import { getNeonSql, initDatabaseSchema, readTenantWorkspaceState } from '../db.ts';
import { buildPurchaseInvoiceDuplicateKey, validatePurchaseInvoiceForConfirmation, type PurchaseInvoiceDraft } from './purchaseInvoice.ts';

export interface PurchaseInvoiceMapping {
  productId: string;
  unitFactor: number;
}

export interface CommitPurchaseInvoiceInput {
  draft: PurchaseInvoiceDraft;
  mappings: PurchaseInvoiceMapping[];
  exchangeRate: number;
  userId: string;
  landedFreight?: LandedFreight | null;
}

const round = (value: number) => Math.round((value + Number.EPSILON) * 10000) / 10000;
const inventoryAccount: Record<string, string> = {
  'Materia prima': 'Inventario de Materias Primas',
  'Mercancía': 'Inventario de Mercancía',
  'Productos en proceso': 'Inventario de Productos en Proceso',
  'Productos terminados': 'Inventario de Productos Terminados',
};

const defaultPurchasePersistence = { getNeonSql, initDatabaseSchema, readTenantWorkspaceState };

export async function commitPurchaseInvoice(
  input: CommitPurchaseInvoiceInput,
  persistence = defaultPurchasePersistence,
) {
  const sql = persistence.getNeonSql();
  if (!sql) throw new Error('No existe una conexión de base de datos para la empresa activa.');
  await persistence.initDatabaseSchema();
  const { draft } = input;
  const landedFreight = normalizeLandedFreight(input.landedFreight);
  const freightShares = landedFreight ? allocateLandedFreight(draft.lines, landedFreight.amount) : [];
  // The original supplier fiscal total is never inflated by a separate carrier invoice.
  const freightKey = landedFreight ? freightDuplicateKey(landedFreight) : null;
  const errors = validatePurchaseInvoiceForConfirmation(draft);
  if (errors.length) throw new Error(errors.join(' '));
  if (!(input.exchangeRate > 0) || !Number.isFinite(input.exchangeRate)) {
    throw new Error('Indica la tasa BCV correspondiente a la fecha de la factura.');
  }
  if (input.mappings.length !== draft.lines.length) throw new Error('Debes relacionar cada renglón con un producto del inventario.');
  const duplicateKey = buildPurchaseInvoiceDuplicateKey(draft);
  if (!duplicateKey) throw new Error('No se pudo construir la clave de control de duplicados del documento.');

  await persistence.readTenantWorkspaceState();
  // Keep PostgreSQL's exact timestamp as text: JavaScript Date truncates microseconds.
  const versionRows = await sql`SELECT state, updated_at::text AS version FROM nexoss_workspace_state WHERE id = 'current' LIMIT 1`;
  const state = versionRows[0]?.state as Record<string, unknown> | undefined;
  if (!state || !Array.isArray(state.products) || !Array.isArray(state.movements)) {
    throw new Error('No se pudo leer el inventario de la empresa. No se registró la compra.');
  }
  const expectedUpdatedAt = versionRows[0]?.version;
  if (!expectedUpdatedAt) throw new Error('El estado de inventario no tiene versión; vuelve a cargar la aplicación antes de confirmar.');

  const products = (state.products as any[]).map((product) => ({ ...product }));
  const movements = [...(state.movements as any[])];
  const productIndex = new Map(products.map((product, index) => [String(product.id), index]));
  const selectedIds = Array.from(new Set(input.mappings.map(mapping => String(mapping?.productId || '').trim())));
  if (selectedIds.some(id => !id || !productIndex.has(id) || products[productIndex.get(id)!].activo === false)) {
    throw new Error('Relaciona todos los renglones con productos vigentes de esta empresa.');
  }
  const canonical = await sql`
    SELECT id, stock::text AS stock, costo::text AS costo,
           updated_at::text AS version, clasificacion_inventario AS classification
    FROM shoe_products
    WHERE id IN (SELECT value FROM jsonb_array_elements_text(${JSON.stringify(selectedIds)}::jsonb))
  `;
  if (canonical.length !== selectedIds.length) {
    throw new Error('Un producto vinculado ya no está en el inventario de la empresa. Vuelve a elegirlo antes de confirmar.');
  }
  const canonicalById = new Map(canonical.map(row => [String(row.id), row]));
  for (const id of selectedIds) {
    const row = canonicalById.get(id)!;
    const item = products[productIndex.get(id)!];
    const stock = Number(row.stock), cost = Number(row.costo);
    if (row.stock == null || row.costo == null || !Number.isFinite(stock) || stock < 0 || !Number.isFinite(cost) || cost < 0) {
      throw new Error('El saldo o costo de uno de los productos requiere revisión antes de confirmar la compra.');
    }
    // The workspace JSON is a convenience snapshot, not the source of stock or cost.
    item.stock = stock;
    item.costo = cost;
    item.clasificacion_inventario = row.classification;
  }
  const touchedProductIds = new Set<string>();
  const now = new Date().toISOString();
  const invoiceId = randomUUID();
  const journalId = randomUUID();
  const currency = draft.currency === 'USD' ? 'USD' : 'Bs';
  const exchangeRate = round(input.exchangeRate);
  const persistedLines = draft.lines.map((line, index) => {
    const mapping = input.mappings[index];
    const productAt = productIndex.get(String(mapping?.productId || '').trim());
    if (productAt === undefined) throw new Error(`El renglón ${index + 1} no está vinculado a un producto vigente de esta empresa.`);
    if (!(mapping.unitFactor > 0) || !Number.isFinite(mapping.unitFactor)) {
      throw new Error(`Indica el factor de conversión de unidad para el renglón ${index + 1}.`);
    }
    const product = products[productAt];
    touchedProductIds.add(String(product.id));
    const inventoryQuantity = round(line.quantity * mapping.unitFactor);
    if (!(inventoryQuantity > 0)) throw new Error(`La cantidad convertida del renglón ${index + 1} no es válida.`);
    const merchandiseNet = round(Number(line.lineTotal) - Number(line.taxAmount));
    const freightAllocated = freightShares[index] || 0;
    const landedLineCost = round(merchandiseNet + freightAllocated);
    // Existing no-freight purchases retain the historical calculation.
    const costPerInventoryUnit = landedFreight ? landedLineCost / inventoryQuantity : line.unitCost / mapping.unitFactor;
    const unitCostUsd = draft.currency === 'USD' ? round(costPerInventoryUnit) : round(costPerInventoryUnit / exchangeRate);
    const oldStock = Number(product.stock || 0);
    const oldCost = Number(product.costo || 0);
    const newStock = round(oldStock + inventoryQuantity);
    const averageCost = newStock > 0 ? round(((oldStock * oldCost) + (inventoryQuantity * unitCostUsd)) / newStock) : unitCostUsd;
    product.stock = newStock;
    product.costo = averageCost;
    product.unidad_medida = product.unidad_medida || line.unit;
    const movement = {
      id: randomUUID(),
      producto_id: product.id,
      producto_nombre: product.nombre || line.description,
      sku: product.sku || line.sku || '',
      talla: product.talla || product.unidad_medida || line.unit,
      marca: product.marca || '',
      tipo: 'entrada',
      cantidad: inventoryQuantity,
      stock_anterior: oldStock,
      stock_nuevo: newStock,
      motivo: `Compra de proveedor ${draft.supplierName}`,
      fecha: now,
      usuario: input.userId,
      costo_unitario_usd: unitCostUsd,
      costo_unitario_bs: round(unitCostUsd * exchangeRate),
      tasa_cambio: exchangeRate,
      documento: draft.invoiceNumber || draft.controlNumber,
    };
    movements.unshift(movement);
    return {
      ...line,
      productId: product.id,
      productName: product.nombre || line.description,
      unitFactor: mapping.unitFactor,
      inventoryQuantity,
      inventoryUnit: product.unidad_medida || line.unit,
      unitCostUsd,
      ...(landedFreight ? { freightAllocated, landedLineCost } : {}),
      movementId: movement.id,
    };
  });

  const changedProductRows = products
    .filter((product) => touchedProductIds.has(String(product.id)))
    .map((product) => ({
      id: String(product.id),
      stock: Number(product.stock || 0),
      costo: Number(product.costo || 0),
      previous_stock: canonicalById.get(String(product.id))!.stock,
      previous_cost: canonicalById.get(String(product.id))!.costo,
      previous_version: canonicalById.get(String(product.id))!.version,
      previous_classification: canonicalById.get(String(product.id))!.classification,
    }));
  const expectedProductsCount = changedProductRows.length;
  if (!expectedProductsCount) throw new Error('No hay productos del inventario vinculados a esta factura.');

  const lineNet = round(persistedLines.reduce((sum, line) => sum + Math.max(0, Number(line.lineTotal || 0) - Number(line.taxAmount || 0)), 0));
  const taxTotal = round(draft.taxTotal);
  const grandTotal = round(draft.grandTotal);
  if (!(grandTotal > 0) || Math.abs(lineNet + taxTotal - grandTotal) > 0.05) {
    throw new Error('Los importes de los renglones no coinciden con el total de la factura. Corrige los importes antes de confirmar.');
  }
  const lineTaxes = round(persistedLines.reduce((sum, line) => sum + Number(line.taxAmount || 0), 0));
  if (Math.abs(lineTaxes - taxTotal) > 0.05) throw new Error('El IVA de los renglones no coincide con el IVA total de la factura.');

  const accountDebits = new Map<string, number>();
  for (const line of persistedLines) {
    const account = inventoryAccount[line.inventoryClassification] || 'Inventario de Mercancía';
    accountDebits.set(account, round((accountDebits.get(account) || 0) + Math.max(0, Number(line.lineTotal || 0) - Number(line.taxAmount || 0)) + (landedFreight ? Number(line.freightAllocated || 0) : 0)));
  }
  const journalTotal = round(grandTotal + (landedFreight?.amount ?? 0));
  if (landedFreight && (Math.abs(round(lineNet + taxTotal) - grandTotal) > 0.00001 ||
      Math.abs(lineTaxes - taxTotal) > 0.00001)) {
    throw new Error('Para capitalizar el flete, los importes de mercancía e IVA deben cuadrar exactamente con la factura.');
  }
  const journalLines = [
    ...Array.from(accountDebits.entries()).map(([cuenta, debe]) => ({
      partida: '01', cuenta, subcuenta: '', clasificacion: 'Activo corriente',
      subclasificacion: 'Inventario', moneda: currency, debe, haber: 0,
      debe_usd: draft.currency === 'USD' ? debe : round(debe / exchangeRate), haber_usd: 0,
      venta_compra: 'Compra',
    })),
    ...(taxTotal > 0 ? [{
      partida: '01', cuenta: 'IVA Crédito Fiscal', subcuenta: '', clasificacion: 'Activo corriente',
      subclasificacion: 'Impuestos recuperables', moneda: currency, debe: taxTotal, haber: 0,
      debe_usd: draft.currency === 'USD' ? taxTotal : round(taxTotal / exchangeRate), haber_usd: 0,
      venta_compra: 'Compra',
    }] : []),
    {
      partida: '02', cuenta: 'Proveedores', subcuenta: draft.supplierName, clasificacion: 'Pasivo corriente',
      subclasificacion: 'Cuentas por pagar', moneda: currency, debe: 0, haber: grandTotal,
      debe_usd: 0, haber_usd: draft.currency === 'USD' ? grandTotal : round(grandTotal / exchangeRate),
      venta_compra: 'Compra',
    },
    ...(landedFreight ? [{
      partida: '03', cuenta: 'Cuentas por Pagar', subcuenta: landedFreight.carrier,
      clasificacion: 'Pasivo corriente', subclasificacion: 'Flete de adquisición', moneda: currency,
      debe: 0, haber: landedFreight.amount, debe_usd: 0,
      haber_usd: draft.currency === 'USD' ? landedFreight.amount : round(landedFreight.amount / exchangeRate),
      venta_compra: '',
    }] : []),
  ];
  const nextState = {
    ...state,
    products,
    movements,
    updatedAt: now,
  };
  const invoicePayload = {
    id: invoiceId,
    supplierName: draft.supplierName,
    supplierTaxId: draft.supplierTaxId,
    invoiceNumber: draft.invoiceNumber,
    controlNumber: draft.controlNumber,
    issueDate: draft.issueDate,
    currency: draft.currency,
    exchangeRate,
    subtotal: draft.subtotal,
    discountTotal: draft.discountTotal,
    taxableBase: draft.taxableBase,
    exemptBase: draft.exemptBase,
    taxTotal,
    grandTotal,
    lines: persistedLines,
    ...(landedFreight ? {
      landedCost: { ...landedFreight, duplicateKey: freightKey, currency: draft.currency, exchangeRate,
        allocated: freightShares, totalAcquisition: journalTotal, treatment: 'capitalized_separate_payable' },
    } : {}),
    duplicateKey,
    sourceModel: draft.sourceModel,
    createdAt: now,
    createdBy: input.userId,
  };
  const journal = {
    id: journalId,
    fecha: draft.issueDate,
    numero_asiento: `COMP-${invoiceId.slice(0, 8).toUpperCase()}`,
    tipo: 'compra',
    origen: 'purchase_invoice',
    origen_id: invoiceId,
    sujeto: draft.supplierName,
    rif: draft.supplierTaxId,
    documento: draft.invoiceNumber || draft.controlNumber,
    tipo_documento: 'FACTURA',
    metodo_pago: 'Crédito proveedor',
    tasa_dolar: exchangeRate,
    total_debe: journalTotal,
    total_haber: journalTotal,
    lineas: journalLines,
    libro_compra_venta: true,
    total_compras: grandTotal,
    compras_no_gravadas: draft.exemptBase,
    compras_gravadas: draft.taxableBase,
    porcentaje_impuesto: 0,
    observaciones: landedFreight
      ? 'Compra y flete capitalizado. Comprobante de flete: ' + landedFreight.reference + ' · ' + landedFreight.carrier + '. Pendiente de pago por separado.'
      : 'Asiento generado desde factura de compra confirmada.',
  };

  await sql`CREATE TABLE IF NOT EXISTS purchase_invoices (
    id VARCHAR(64) PRIMARY KEY,
    duplicate_key TEXT NOT NULL UNIQUE,
    supplier_name VARCHAR(180) NOT NULL,
    supplier_tax_id VARCHAR(50) NOT NULL,
    invoice_number VARCHAR(100),
    control_number VARCHAR(100),
    issue_date DATE NOT NULL,
    currency VARCHAR(10) NOT NULL,
    exchange_rate NUMERIC(14, 4) NOT NULL,
    grand_total NUMERIC(16, 4) NOT NULL,
    lines JSONB NOT NULL,
    document JSONB NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'confirmed',
    accounting_entry_id VARCHAR(64),
    created_by VARCHAR(128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`;

  // Unique carrier/document per tenant: a freight voucher must not be capitalized twice.
  if (landedFreight) {
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_invoices_landed_cost_key
      ON purchase_invoices ((document->'landedCost'->>'duplicateKey'))
      WHERE document->'landedCost'->>'duplicateKey' IS NOT NULL`;
  }
  let result: any[];
  try {
    result = await sql`
      WITH lock_key AS (
        SELECT pg_advisory_xact_lock(hashtext(${duplicateKey}))
      ),
      state_lock AS MATERIALIZED (
        SELECT id
        FROM nexoss_workspace_state
        WHERE id = 'current' AND updated_at = ${expectedUpdatedAt}::timestamptz
        FOR UPDATE
      ),
      existing AS (
        SELECT id FROM purchase_invoices WHERE duplicate_key = ${duplicateKey} LIMIT 1
      ),
      requested_products AS (
        SELECT *
        FROM jsonb_to_recordset(${JSON.stringify(changedProductRows)}::jsonb)
          AS requested(id text, stock numeric, costo numeric,
                       previous_stock numeric, previous_cost numeric,
                       previous_version text, previous_classification text)
      ),
      locked_products AS MATERIALIZED (
        SELECT p.id FROM shoe_products AS p
          JOIN requested_products AS r ON r.id=p.id
          CROSS JOIN state_lock
        WHERE p.updated_at IS NOT DISTINCT FROM r.previous_version::timestamptz
          AND p.stock IS NOT DISTINCT FROM r.previous_stock
          AND p.costo IS NOT DISTINCT FROM r.previous_cost
          AND p.clasificacion_inventario IS NOT DISTINCT FROM r.previous_classification
        ORDER BY p.id
        FOR UPDATE OF p
      ),
      eligible AS MATERIALIZED (
        SELECT 1 FROM state_lock
        WHERE (SELECT count(*) FROM locked_products)=${expectedProductsCount}
          AND EXISTS (SELECT 1 FROM lock_key)
          AND NOT EXISTS (SELECT 1 FROM existing)
      ),
      product_updates AS (
        UPDATE shoe_products AS product
        SET stock = requested.stock,
            costo = requested.costo,
            updated_at = NOW()
        FROM requested_products AS requested
        WHERE product.id = requested.id
          AND EXISTS (SELECT 1 FROM eligible)
        RETURNING product.id
      ),
      updated AS (
        UPDATE nexoss_workspace_state
        SET state = ${JSON.stringify(nextState)}::jsonb, updated_at = NOW()
        WHERE id = 'current'
          AND updated_at = ${expectedUpdatedAt}::timestamptz
          AND (SELECT COUNT(*) FROM product_updates) = ${expectedProductsCount}
        RETURNING id
      ),
      inserted AS (
        INSERT INTO purchase_invoices
          (id, duplicate_key, supplier_name, supplier_tax_id, invoice_number, control_number, issue_date, currency, exchange_rate, grand_total, lines, document, status, accounting_entry_id, created_by, created_at)
        SELECT
          ${invoiceId}, ${duplicateKey}, ${draft.supplierName}, ${draft.supplierTaxId}, ${draft.invoiceNumber || null}, ${draft.controlNumber || null}, ${draft.issueDate}::date, ${draft.currency}, ${exchangeRate}, ${grandTotal}, ${JSON.stringify(persistedLines)}::jsonb, ${JSON.stringify(invoicePayload)}::jsonb, 'confirmed', ${journalId}, ${input.userId}, ${now}::timestamptz
        FROM updated
        RETURNING id
      ),
      supplier_contact AS (
        INSERT INTO business_contacts (id, tipo, documento, nombre, created_at, updated_at)
        SELECT ${randomUUID()}, 'proveedor', ${draft.supplierTaxId}, ${draft.supplierName}, NOW(), NOW()
        FROM inserted
        ON CONFLICT (tipo, documento) DO UPDATE
          SET nombre = EXCLUDED.nombre, updated_at = NOW()
        RETURNING id
      ),
      journal AS (
        INSERT INTO accounting_entries
          (id, fecha, numero_asiento, tipo, origen, origen_id, sujeto, rif, documento, tipo_documento, metodo_pago, tasa_dolar, total_debe, total_haber, lineas, libro_compra_venta, total_compras, compras_no_gravadas, compras_gravadas, porcentaje_impuesto, observaciones, updated_at)
        SELECT
          ${journalId}, ${draft.issueDate}::timestamptz, ${journal.numero_asiento}, 'compra', 'purchase_invoice', ${invoiceId},
          ${draft.supplierName}, ${draft.supplierTaxId}, ${draft.invoiceNumber || draft.controlNumber}, 'FACTURA', 'Crédito proveedor',
          ${exchangeRate}, ${journalTotal}, ${journalTotal}, ${JSON.stringify(journalLines)}::jsonb, TRUE, ${grandTotal},
          ${draft.exemptBase}, ${draft.taxableBase}, 0, ${journal.observaciones}, NOW()
        FROM inserted
        WHERE EXISTS (SELECT 1 FROM supplier_contact)
        RETURNING id
      )
      SELECT
        (SELECT COUNT(*)::int FROM inserted) AS inserted_count,
        (SELECT COUNT(*)::int FROM product_updates) AS products_updated_count,
        (SELECT COUNT(*)::int FROM updated) AS updated_count,
        (SELECT COUNT(*)::int FROM journal) AS journal_count,
        (SELECT COUNT(*)::int FROM inserted) AS finalized_count,
        -- If a database rule blocks any write after the prechecks, roll back the whole
        -- statement rather than reporting failure after changing one of the ledgers.
        1 / CASE WHEN EXISTS (SELECT 1 FROM eligible) AND (
          (SELECT count(*) FROM product_updates) <> ${expectedProductsCount}
          OR (SELECT count(*) FROM updated) <> 1
          OR (SELECT count(*) FROM inserted) <> 1
          OR (SELECT count(*) FROM journal) <> 1
        ) THEN 0 ELSE 1 END AS atomic_guard
    `;
  } catch (error) {
    const dbError = error as { code?: unknown; constraint?: unknown; message?: unknown };
    if (dbError?.code === '22012') {
      throw new Error('El inventario cambió durante la confirmación. No se registró la compra; actualiza la pantalla y vuelve a revisar.');
    }
    if (String(dbError?.constraint || '') === 'purchase_invoices_landed_cost_key') {
      throw new Error('Este comprobante de flete ya fue registrado; no se modificó la compra ni el inventario.');
    }
    if (dbError?.code === '23505' || String(dbError?.constraint || '').includes('purchase_invoices_duplicate_key')) {
      throw new Error('Esta factura ya fue registrada en esta empresa. No se modificó el inventario.');
    }
    throw error;
  }
  const row = result[0] || {};
  if (Number(row.inserted_count || 0) === 0) {
    const duplicate = await sql`SELECT id FROM purchase_invoices WHERE duplicate_key = ${duplicateKey} LIMIT 1`;
    if (duplicate.length) throw new Error('Esta factura ya fue registrada en esta empresa. No se modificó el inventario.');
    throw new Error('El inventario cambió durante la confirmación. Actualiza la pantalla y vuelve a revisar.');
  }
  if (Number(row.products_updated_count || 0) !== expectedProductsCount || Number(row.updated_count || 0) !== 1 || Number(row.journal_count || 0) !== 1 || Number(row.finalized_count || 0) !== 1) {
    throw new Error('El inventario cambió durante la confirmación. No se registró la compra; actualiza la pantalla y vuelve a revisar.');
  }
  return { invoiceId, accountingEntryId: journalId, productsUpdated: expectedProductsCount, grandTotal, currency: draft.currency, ...(landedFreight ? { freight: landedFreight.amount, totalAcquisition: journalTotal } : {}) };
}

// La clave vive dentro de la base de cada empresa. Los gastos históricos no se
// sobrescriben ni se indexan como únicos: solo se comparan al recibir altas.
export const EXPENSE_DUPLICATE_CONSTRAINTS = new Set([
  'nexoss_expense_ref_rif_unique', 'nexoss_expense_ref_payee_unique', 'nexoss_expense_ref_bank_unique',
  'nexoss_expense_ref_unscoped_unique', 'nexoss_purchase_payment_expense_unique',
]);

export const EXPENSE_DEDUP_SCHEMA = [
  `CREATE OR REPLACE FUNCTION nexoss_expense_key(text) RETURNS text
   LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
     SELECT NULLIF(regexp_replace(upper(translate(coalesce($1,''), 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun')), '[^A-Z0-9]', '', 'g'), '')
   $$`,
  `CREATE OR REPLACE FUNCTION nexoss_expense_bank_key(text) RETURNS text
   LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
     SELECT CASE
       WHEN nexoss_expense_key($1) IN ('BDV','BANCODEVENEZUELA','BANCODEVENEZUELA0102','PAGOMOVILBDV') THEN 'BDV'
       WHEN nexoss_expense_key($1) IN ('BNC','BANCONACIONALDECREDITO','BANCONACIONALDECREDITO0191','BNC0191') THEN 'BNC'
       WHEN nexoss_expense_key($1) ~ '^(EFECTIVO|CAJA|PUNTODEVENTA|POS|CASHEA|OTRO)' THEN NULL
       ELSE nexoss_expense_key($1) END
   $$`,
  `CREATE OR REPLACE FUNCTION nexoss_expense_payee_key(text) RETURNS text
   LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
     SELECT CASE WHEN nexoss_expense_key($1) IN ('PROVEEDOR','PROVEEDORNOESPECIFICADO','SINPROVEEDOR')
       THEN NULL ELSE nexoss_expense_key($1) END
   $$`,
  'ALTER TABLE expenses ADD COLUMN IF NOT EXISTS dedup_reference text, ADD COLUMN IF NOT EXISTS dedup_rif text, ADD COLUMN IF NOT EXISTS dedup_payee text, ADD COLUMN IF NOT EXISTS dedup_bank text',
  'CREATE UNIQUE INDEX IF NOT EXISTS nexoss_expense_ref_rif_unique ON expenses (dedup_reference, dedup_rif) WHERE dedup_reference IS NOT NULL AND dedup_rif IS NOT NULL',
  'CREATE UNIQUE INDEX IF NOT EXISTS nexoss_expense_ref_payee_unique ON expenses (dedup_reference, dedup_payee) WHERE dedup_reference IS NOT NULL AND dedup_payee IS NOT NULL',
  'CREATE UNIQUE INDEX IF NOT EXISTS nexoss_expense_ref_bank_unique ON expenses (dedup_reference, dedup_bank) WHERE dedup_reference IS NOT NULL AND dedup_bank IS NOT NULL',
  'CREATE UNIQUE INDEX IF NOT EXISTS nexoss_expense_ref_unscoped_unique ON expenses (dedup_reference) WHERE dedup_reference IS NOT NULL AND dedup_rif IS NULL AND dedup_payee IS NULL AND dedup_bank IS NULL',
  'CREATE INDEX IF NOT EXISTS nexoss_expense_ref_lookup ON expenses (nexoss_expense_key(comprobante_ref)) WHERE comprobante_ref IS NOT NULL',
];

export const UPSERT_EXPENSE_WITH_CHECK = `
WITH checked AS (
  SELECT nexoss_expense_key($13::text) AS ref, nexoss_expense_key($6::text) AS rif,
    nexoss_expense_payee_key($5::text) AS payee, nexoss_expense_bank_key($7::text) AS bank
)
INSERT INTO expenses (
  id, fecha, categoria, descripcion, beneficiario, beneficiario_rif,
  cuenta_origen, moneda, monto, tasa_cambio, monto_usd, monto_bs,
  comprobante_ref, registrado_por, notas, foto_factura, metodo_pago, cuenta_transferencia_id,
  dedup_reference, dedup_rif, dedup_payee, dedup_bank
)
-- El tipo explícito debe ser el mismo en CTE, INSERT y búsqueda de ID.
SELECT $1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text,
  $9::numeric, $10::numeric, $11::numeric, $12::numeric, $13::text, $14::text,
  $15::text, $16::text, $17::text, $18::text, ref, rif, payee, bank
FROM checked c
WHERE c.ref IS NULL OR EXISTS (SELECT 1 FROM expenses WHERE id = $1::text)
OR NOT EXISTS (
  SELECT 1 FROM expenses old
  WHERE old.comprobante_ref IS NOT NULL
  AND nexoss_expense_key(old.comprobante_ref) = c.ref
  AND (
    nexoss_expense_key(old.beneficiario_rif) = c.rif
    OR nexoss_expense_payee_key(old.beneficiario) = c.payee
    OR nexoss_expense_bank_key(old.cuenta_origen) = c.bank
    OR (c.rif IS NULL AND c.payee IS NULL AND c.bank IS NULL
      AND nexoss_expense_key(old.beneficiario_rif) IS NULL
      AND nexoss_expense_payee_key(old.beneficiario) IS NULL
      AND nexoss_expense_bank_key(old.cuenta_origen) IS NULL)
  )
)
ON CONFLICT (id) DO UPDATE SET
  fecha = EXCLUDED.fecha, categoria = EXCLUDED.categoria, descripcion = EXCLUDED.descripcion,
  beneficiario = EXCLUDED.beneficiario, beneficiario_rif = EXCLUDED.beneficiario_rif,
  cuenta_origen = EXCLUDED.cuenta_origen, moneda = EXCLUDED.moneda, tasa_cambio = EXCLUDED.tasa_cambio,
  monto = EXCLUDED.monto, monto_usd = EXCLUDED.monto_usd, monto_bs = EXCLUDED.monto_bs,
  metodo_pago = COALESCE(EXCLUDED.metodo_pago, expenses.metodo_pago),
  foto_factura = COALESCE(EXCLUDED.foto_factura, expenses.foto_factura)
RETURNING (xmax = 0) AS inserted
`;

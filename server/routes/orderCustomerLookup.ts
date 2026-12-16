import { FITGURT_ORDER_PICKER_COMPANY_ID } from '../../src/domain/orderProducts.ts';

type LookupRow = { id?: unknown; name?: unknown; document?: unknown; phone?: unknown; address?: unknown };
type Read = (sql: string, values: unknown[]) => Promise<LookupRow[]>;

const FROM_CUSTOMERS = `
 FROM company_shared_contact_relations r
 JOIN platform_shared_contacts c ON c.id = r.contact_id
 WHERE r.company_id = $1 AND r.contact_type = 'cliente'
`;
const nameSelect = `COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.name, NULLIF(c.surname, ''))), ''), c.trade_name) AS name`;
const foldInSql = (expression: string) =>
  `translate(lower(${expression}), 'áàäâãåéèëêíìïîóòöôõúùüûñç', 'aaaaaaeeeeiiiiooooouuuunc')`;
const fullName = foldInSql(`CONCAT_WS(' ', c.name, c.surname, c.trade_name)`);
const displayedDocument = `COALESCE(NULLIF(btrim(c.document_display), ''), NULLIF(btrim(c.document_normalized), ''), '')`;
const onlyValidSantoTome = (companyId: string) => companyId === FITGURT_ORDER_PICKER_COMPANY_ID
  ? `AND (strpos(regexp_replace(${fullName}, '[^a-z0-9]+', ' ', 'g'), 'santo tome') = 0 OR ${displayedDocument} <> '')`
  : '';

export function normalizeOrderCustomerSearch(value: unknown) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 80);
  if (trimmed.length < 2) return null;
  const name = trimmed.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('es').replace(/\s+/g, ' ');
  // Don't use SQL wildcards to interpret user input and don't allow punctuation-only broad queries.
  if (!/[\p{L}\p{N}]{2}/u.test(name) && !/^\p{L}[\s.-]*\p{N}$/u.test(name)) return null;
  const normalizedDocument = name.toUpperCase().replace(/[.\s-]/g, '');
  const document = /^(?:[VEJGPC]|RIF)?[0-9]{2,14}$/.test(normalizedDocument) ? normalizedDocument : '';
  return { name, document };
}

const trimField = (v: unknown, max: number) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const summary = (r: LookupRow) => ({ id: trimField(r.id,80), name: trimField(r.name,240), document: trimField(r.document,60) });

export async function queryOrderCustomerSuggestions(read: Read, companyId: string, rawSearch: unknown) {
  const search = normalizeOrderCustomerSearch(rawSearch);
  if (!search) return [];
  const rows = await read(
    `SELECT c.id, ${nameSelect}, ${displayedDocument} AS document
     ${FROM_CUSTOMERS} ${onlyValidSantoTome(companyId)}
     AND (strpos(${fullName}, $2) > 0 OR ($3 <> '' AND strpos(c.document_normalized, $3) > 0))
     ORDER BY CASE WHEN $3 <> '' AND c.document_normalized = $3 THEN 0
                   WHEN strpos(${fullName}, $2) = 1 THEN 1 ELSE 2 END,
              c.name, c.surname, c.id
     LIMIT 8`,
    [companyId, search.name, search.document]
  );
  return rows.map(summary).filter(r => r.id && r.name);
}

export async function queryOrderCustomerDetails(read: Read, companyId: string, rawId: unknown) {
  const id = trimField(rawId,80);
  if (id !== rawId || !/^[A-Za-z0-9-]{1,80}$/.test(id)) return null;
  const [row] = await read(
    `SELECT c.id, ${nameSelect}, ${displayedDocument} AS document, c.phone,
       c.fiscal_address AS address
     ${FROM_CUSTOMERS} ${onlyValidSantoTome(companyId)} AND c.id = $2
     LIMIT 1`,
    [companyId,id],
  );
  if (!row) return null;
  const fields=summary(row);
  if (!fields.id || !fields.name) return null;
  return { ...fields, phone: trimField(row.phone,60), address: trimField(row.address,500) };
}

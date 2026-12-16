import type { OrderCustomerBranch, OrderCustomerDetails } from '../../src/domain/orderCustomerDraft.ts';

export type OrderCustomerTenantSql = (query: TemplateStringsArray, ...values: any[]) => Promise<any[]>;
const trim = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export async function enrichOrderCustomerFromTenant(sql: OrderCustomerTenantSql, customer: OrderCustomerDetails): Promise<OrderCustomerDetails> {
  const document = customer.document.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z]{0,3}[0-9]{5,14}$/.test(document)) return customer;

  const [tables] = await sql`
    SELECT to_regclass('public.business_contacts') IS NOT NULL AS has_contacts,
           to_regclass('public.sales_transactions') IS NOT NULL AS has_sales,
           to_regclass('public.nexoss_shelf_branches') IS NOT NULL AS has_branches
  `;
  let address = customer.address;
  if (!address && tables?.has_contacts) {
    const local = await sql`
      SELECT min(btrim(direccion)) AS address FROM business_contacts
      WHERE tipo='cliente' AND regexp_replace(upper(coalesce(documento,'')), '[^A-Z0-9]', '', 'g')=${document}
        AND nullif(btrim(direccion),'') IS NOT NULL
      GROUP BY lower(btrim(direccion)) LIMIT 2
    `;
    if (local.length === 1) address = trim(local[0].address,500);
    if (local.length > 1) address = ''; // no assumption when different addresses are recorded
    if (local.length === 0 && tables?.has_sales) address = await uniqueInvoiceAddress(sql,document);
  } else if (!address && tables?.has_sales) {
    address = await uniqueInvoiceAddress(sql,document);
  }

  let branches: OrderCustomerBranch[] = [];
  if (tables?.has_contacts && tables?.has_branches) {
    const rows = await sql`
      SELECT b.id,b.name,b.address
      FROM nexoss_shelf_branches b JOIN business_contacts c ON c.id=b.contact_id
      WHERE c.tipo='cliente' AND regexp_replace(upper(coalesce(c.documento,'')), '[^A-Z0-9]', '', 'g')=${document}
        AND nullif(btrim(b.address),'') IS NOT NULL
      ORDER BY b.name,b.id LIMIT 40
    `;
    branches = rows.map(row=>({id:trim(row.id,80),name:trim(row.name,240),address:trim(row.address,500)}))
      .filter(row=>row.id && row.name && row.address);
  }
  return {...customer,address,...(branches.length?{branches}:{})};
}

async function uniqueInvoiceAddress(sql: OrderCustomerTenantSql, document: string) {
  const rows = await sql`
    SELECT min(btrim(cliente_direccion)) AS address FROM sales_transactions
    WHERE regexp_replace(upper(coalesce(cliente_rif,'')), '[^A-Z0-9]', '', 'g')=${document}
      AND lower(coalesce(estado,'completada')) NOT IN ('anulada','cancelada')
      AND nullif(btrim(cliente_direccion),'') IS NOT NULL
    GROUP BY lower(btrim(cliente_direccion)) LIMIT 2
  `;
  return rows.length === 1 ? trim(rows[0].address,500) : '';
}

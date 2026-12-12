export const CASHEA_EXCEL_PREFIX = 'CASHEA_EXCEL_ROW:';
export const CASHEA_QUOTA_LINK = 'cuota_cashea';

export function cents(value: unknown): number | null {
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^\d{1,12}(?:[.,]\d{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.replace(',', '.').split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

// Only presentation separators: never drop a prefix or any leading zero.
export function invoiceKey(value: unknown): string {
  return typeof value === 'string' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
}

export function casheaDetails(notes: unknown) {
  if (typeof notes !== 'string' || !notes.startsWith(CASHEA_EXCEL_PREFIX)) return null;
  try {
    const raw = notes.slice(CASHEA_EXCEL_PREFIX.length);
    const value = JSON.parse(raw.replace(/\} \| [^]*$/, '}'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const str = (key: string) => typeof value[key] === 'string' ? value[key].trim() as string : '';
    return {
      factura: str('factura'), orden: str('orden'), cuota: str('cuota'), fecha: str('fechaTransaccion'),
      metodo: str('metodoPago'), cuenta: str('cuenta'), sucursal: str('sucursal'),
      assignedCents: cents(value.montoAsignado), depositCents: cents(value.montoVES),
      rate: Number(value.tasaCambio),
    };
  } catch {
    return null;
  }
}

export function isCasheaPayment(account: unknown): boolean {
  return typeof account === 'string' && /\bcashea\b/i.test(account);
}

export function canLinkCasheaRow(row: {notas?: unknown; estado_conciliacion?: unknown; vinculado_id?: unknown; tipo?:unknown}) {
  const detail = casheaDetails(row.notas);
  return row.tipo === 'credito_ingreso' && row.estado_conciliacion === 'pendiente'
    && !row.vinculado_id && !!detail?.orden && !!invoiceKey(detail.factura)
    && /^[1-9]\d*(?:\s*,\s*[1-9]\d*)*$/.test(detail.cuota) && !!detail.assignedCents;
}

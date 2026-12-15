import { getSaleDateKey, getTodayVenezuela } from '../utils/dateUtils.ts';

export function countsTowardsSaleRevenue(sale: { estado?: string | null }): boolean {
  return sale.estado !== 'anulada';
}

export function sumDailySaleRevenue(
  sales: ReadonlyArray<{ estado?: string | null; fecha: string; total_usd: number | string }>,
  day = getTodayVenezuela(),
): number {
  return sales.reduce((total, sale) => {
    if (!countsTowardsSaleRevenue(sale) || !sale.fecha?.trim() || getSaleDateKey(sale.fecha) !== day) return total;
    const value = Number(sale.total_usd);
    return Number.isFinite(value) ? total + value : total;
  }, 0);
}

export interface MonthlyClose { period: string; receivable: number; serviceNet: number; incidents: number; adjustments: number; settlement: number }
const labels = {
  receivable: 'total de cuotas que faltan en tu banco (sección 1)',
  serviceNet: 'total a descontar por servicios tecnológicos (sección 2)',
  incidents: 'total a descontar por errores (sección 3)',
  adjustments: 'total a descontar por ajustes (sección 4)',
  settlement: 'compensación final que cashea',
} as const;
const normalize = (v: unknown) => typeof v === 'string' ? v.trim().toLowerCase().replace(/\s+/g,' ') : '';
const cents = (v: number) => Math.sign(v) * Math.round((Math.abs(v) + Number.EPSILON) * 100);
export function readMonthlyClose(rows: unknown[][]): MonthlyClose {
  const periods = rows.flatMap(row => row.flatMap(cell => typeof cell === 'string'
    ? Array.from(cell.matchAll(/01\/(\d{2})\/(\d{4})\s*[–—-]\s*(\d{2})\/\1\/\2/g), m => ({ period: m[2]+'-'+m[1], end: Number(m[3]) }))
    : []));
  const validPeriods = [...new Set(periods.filter(({period,end}) => {
    const [y,m] = period.split('-').map(Number);
    return m >= 1 && m <= 12 && end === new Date(Date.UTC(y,m,0)).getUTCDate();
  }).map(({period})=>period))];
  if (validPeriods.length !== 1 || periods.some(p=>p.period!==validPeriods[0])) throw new Error('No se pudo identificar un único mes completo en el reporte Cashea.');
  const data = {} as Omit<MonthlyClose,'period'>;
  for (const [key, label] of Object.entries(labels) as Array<[keyof typeof labels,string]>) {
    const hits = rows.filter(row => row.some(cell => key === 'settlement' ? normalize(cell).startsWith(label) : normalize(cell) === label));
    const values = hits.length === 1 ? hits[0].filter((v): v is number => typeof v === 'number' && Number.isFinite(v)) : [];
    if (values.length !== 1 || !Number.isSafeInteger(cents(values[0]))) throw new Error('Falta un importe inequívoco para «'+label+'». Usa el Excel original de Cashea.');
    data[key] = values[0];
  }
  if (cents(data.receivable)+cents(data.serviceNet)+cents(data.incidents)+cents(data.adjustments)!==cents(data.settlement)) throw new Error('El neto informado no cuadra con los conceptos del reporte.');
  return { period: validPeriods[0], ...data };
}
export interface BankEvidence { fecha: string; tipo: string; referencia: string; monto_bs: number; banco: string; id: string }
export function findCloseDeposit<T extends BankEvidence>(entries: readonly T[], close: MonthlyClose, expected: { reference: string; date: string; rate: number; bank: string }) {
  const {reference,date,rate,bank}=expected;
  if (!(close.settlement > 0) || !bank || !reference.trim() || !date || !Number.isFinite(rate) || rate<=0) return { amount: null, matches: [] as T[] };
  const converted=cents(close.settlement*rate);
  if (!Number.isSafeInteger(converted)) return {amount:null, matches:[] as T[]};
  const matches = entries.filter(m => m.tipo === 'credito_ingreso' && m.banco === bank && m.referencia.trim() === reference.trim() &&
    /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(m.fecha) && m.fecha.slice(0,10) === date && cents(m.monto_bs) === converted);
  return { amount: converted/100, matches };
}

export function readBncCredits(rows: unknown[][]): BankEvidence[] {
  const flat = (v:unknown) => normalize(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s*\(.*\)$/, '');
  const findCols = (r:unknown[]) => [
    r.findIndex(x=>['fecha','fecha valor','fecha de operacion'].includes(flat(x))),
    r.findIndex(x=>['referencia','nro. referencia','numero de referencia','n° referencia'].includes(flat(x))),
    r.findIndex(x=>['credito','creditos','abono','abonos','haber','monto credito'].includes(flat(x))),
  ];
  const headerIndex=rows.findIndex(r=>findCols(r).every(x=>x>=0));
  if(headerIndex<0) throw new Error('El extracto debe mostrar columnas Fecha, Referencia y Crédito (o Abono).');
  const [d,r,c]=findCols(rows[headerIndex]);
  return rows.slice(headerIndex+1).flatMap((row,i)=>{
    const ref=typeof row[r]==='number'&&Number.isSafeInteger(row[r]) ? String(row[r]) : typeof row[r]==='string'?row[r].trim():'';
    const rawDate=row[d];
    let fecha=typeof rawDate==='string'?rawDate.trim():'';
    if(typeof rawDate==='number'&&Number.isInteger(rawDate)&&rawDate>=40000&&rawDate<=80000)
      fecha=new Date(Date.UTC(1899,11,30)+rawDate*86400000).toISOString().slice(0,10);
    const ve=fecha.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
    if(ve) fecha=ve[3]+'-'+ve[2].padStart(2,'0')+'-'+ve[1].padStart(2,'0');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(fecha)||!ref)return [];
    const raw=row[c];
    let amount=typeof raw==='number'?raw:NaN;
    if(typeof raw==='string'){
      const val=raw.trim().replace(/^Bs\.?\s*/i,'');
      if(/^\d[\d.]*,\d{2}$/.test(val)) amount=Number(val.replaceAll('.','').replace(',','.'));
      else if(/^\d+(?:\.\d{1,2})?$/.test(val)) amount=Number(val);
    }
    if(!Number.isFinite(amount)||amount<=0||!Number.isSafeInteger(cents(amount)))return [];
    return [{id:'extracto-'+i,banco:'BNC (extracto local)',tipo:'credito_ingreso',fecha,referencia:ref,monto_bs:amount}];
  });
}

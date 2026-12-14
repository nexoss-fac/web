import {lexxCreditQuery,type LexxInvoice} from './lexxPaymentDraft';
import {CLINIC_BILLING} from '../../domain/clinicBilling';

type DataRow={id:string;invoice:string;customer:string;balance:string|number;paid:string|number;retained?:string|number;currency?:string};
export type LexxMode='fitgurt'|'commercial'|'makd'|'clinic';
export async function lookupLexxCredit(companyId:string,mode:Exclude<LexxMode,'fitgurt'>,prompt:string,signal:AbortSignal){
  const query=lexxCreditQuery(prompt);
  if(!query||query.length<2)return [];
  const headers={'X-Company-Id':companyId};
  const get=async(url:string)=>{
    const response=await fetch(url,{headers,signal,cache:'no-store'});
    if(!response.ok)throw Error('No pude consultar los saldos de esta empresa. Revisa tu acceso.');
    const data=await response.json();
    return Array.isArray(data.rows)?data.rows as DataRow[]:[];
  };
  const q=encodeURIComponent(query);
  const base=mode==='makd'?'/api/sales/credits':'/api/sales/credits-overview';
  const matches=mode==='clinic'?await get(CLINIC_BILLING+'/lexx?q='+q):
    (await Promise.all([get(base+'?status=open&q='+q),get(base+'?status=paid&q='+q)])).flat();
  return Array.from(new Map(matches.map(row=>[row.id,row])).values()).filter(row=>row.id&&row.invoice)
    .map((row):LexxInvoice=>({sale_id:row.id,invoice_number:row.invoice,client_name:row.customer,currency:row.currency==='VES'?'VES':'USD',
      balance:Number(row.balance),paid:Number(row.paid),retained:Number(row.retained||0)}))
    .filter(x=>Number.isFinite(x.balance)&&Number.isFinite(x.paid));
}

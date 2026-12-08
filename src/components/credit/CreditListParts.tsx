import React from 'react';

export type CreditStatus = 'all'|'open'|'paid';
export function CreditFilters({query,status,onQuery,onStatus,entity,allowAll=false,disabled=false,children}:{
  query:string; status:CreditStatus; onQuery:(value:string)=>void; onStatus:(value:CreditStatus)=>void;
  entity:string;allowAll?:boolean;disabled?:boolean;children?:React.ReactNode;
}){
 return <div className="flex flex-wrap gap-2">
  <label className="min-w-[220px] flex-1 text-xs font-semibold text-slate-700">{entity}
   <input className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" value={query} onChange={e=>onQuery(e.target.value)} disabled={disabled}/>
  </label>
  <label className="text-xs font-semibold text-slate-700">Estado
   <select className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" value={status} onChange={e=>onStatus(e.target.value as CreditStatus)} disabled={disabled}>
    {allowAll&&<option value="all">Todas</option>}<option value="open">Con saldo pendiente</option><option value="paid">Pagadas</option>
   </select>
  </label>
  {children}
 </div>;
}

export function CreditCard({heading,description,total,paid,balance,retained,actions,children}:{
 heading:string;description?:string;total:string;paid?:string;balance?:string;retained?:string;actions?:React.ReactNode;children?:React.ReactNode;
}){
 return <article className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
  <div className="flex flex-wrap items-center justify-between gap-3">
   <div><h2 className="break-words font-bold text-slate-900">{heading}</h2><p className="text-xs text-slate-600">{description?`${description} · `:''}Total {total}{paid&&` · Abonado ${paid}`}{retained&&` · IVA retenido ${retained}`}</p></div>
   <div className="flex flex-wrap items-center gap-2">{balance&&<strong className="text-sm">Saldo {balance}</strong>}{actions}</div>
  </div>
  {children}
 </article>;
}

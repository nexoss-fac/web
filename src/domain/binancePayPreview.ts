/** Read-only observation contract, not an authorization or checkout proof. */
export interface BinancePayPreviewInput { transactionId:string; amountUsdt:string; }
export type BinancePayPreviewResult =
  {ok:true;status:'OBSERVED_ONLY';applyAllowed:false;transactionId:string;amountUsdt:string;
    usdEquivalent:string;usdPerUsdt:string;valuationPolicyId:string;transactionTime:string} |
  {ok:false;applyAllowed:false;code:string;message:string};
export function parseBinancePayPreviewInput(value:unknown):BinancePayPreviewInput|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const row=value as Record<string,unknown>;
  if(Object.keys(row).length!==2||typeof row.transactionId!=='string'||typeof row.amountUsdt!=='string'||
    !/^[A-Za-z0-9_-]{1,128}$/.test(row.transactionId)||
    !/^(0|[1-9][0-9]{0,9})(?:\.[0-9]{1,2})?$/.test(row.amountUsdt)||
    Number(row.amountUsdt)<=0)return null;
  return {transactionId:row.transactionId,amountUsdt:row.amountUsdt};
}

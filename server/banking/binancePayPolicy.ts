/** Operational prerequisites must come from authenticated, server-owned company
 * settings (not browser storage or request). The current route is not mounted.
 * Secrets are deliberately separate from this policy.
 */
import { createHash } from 'node:crypto';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import type { TenantStorageContext } from '../multiempresa/companyAccess.ts';
const ROLES=new Set(['owner','admin','cashier','supervisor']);
export type BinancePayScope=Pick<TenantStorageContext,'uid'|'companyId'|'role'|'industryTemplate'>;
export type BinancePayEnvironment=Record<string,string|undefined>;
export interface BinancePayCompanyPolicy {
  companyId:string;
  enabled:boolean;
  // These are owner attestations backed by separately reviewed evidence. They
  // are not evidence of actual account exclusivity or API permissions themselves.
  receiverExclusiveAttested:boolean;
  apiReadOnlyAttested:boolean;
  historyReconciledAttested:boolean;
  apiRegionEligibilityAttested:boolean;
  restrictedEgressAttested:boolean;
  receiverUidSha256:string; // binds the private attestation to the exact receiving UID
  apiKeySha256:string; // rotating the key requires a new read-only attestation
  cutoverApprovedAtUtc:string;
  cutoffUtc:string;
  valuation: {
    id:string;
    mode:'fixed-approved-usd-per-usdt';
    usdPerUsdt:string;
    approvedAtUtc:string;
    validFromUtc:string;
    validUntilUtc:string;
  };
}
type Config = {
  apiKey:string; secret:string; receiver:string;
  notBefore:number; cutoff:number; policyId:string; rate:string; rateAtoms:bigint;
  validFrom:number; validUntil:number;
};
type Guard = {ok:true;config:Config}|{ok:false;code:'DISABLED'|'FORBIDDEN'|'CONFIGURATION_REQUIRED'|'CUTOVER_PENDING'|'VALUATION_INACTIVE'};
const denied=(code:Exclude<Guard,{ok:true}>['code']):Guard=>({ok:false,code});
const UTC=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function timestamp(v:unknown):number|null{
  if(typeof v!=='string'||!UTC.test(v))return null;
  const n=Date.parse(v);
  return Number.isSafeInteger(n)&&new Date(n).toISOString()===v?n:null;
}
export function decimalAtoms(value: unknown, places: number): bigint | null {
  if (typeof value !== 'string' || !new RegExp('^(0|[1-9][0-9]{0,9})(?:\\.[0-9]{1,' + places + '})?$').test(value)) return null;
  const [whole, fraction=''] = value.split('.');
  return BigInt(whole) * (10n ** BigInt(places)) + BigInt(fraction.padEnd(places, '0'));
}
export function permittedBinancePayScope(scope:BinancePayScope|null):scope is BinancePayScope{
  return !!scope?.uid&&scope.companyId===MAKD_CREDIT_COMPANY_ID&&scope.industryTemplate==='footwear'&&ROLES.has(scope.role);
}
export function guardBinancePayPolicy(scope:BinancePayScope|null,policy:BinancePayCompanyPolicy|null|undefined,env:BinancePayEnvironment,now:number):Guard{
  if(!permittedBinancePayScope(scope))return denied('FORBIDDEN');
  if(env.NEXOSS_BINANCE_PAY_PILOT_ENABLED!=='true'||policy?.enabled!==true)return denied('DISABLED');
  if(policy.companyId!==scope.companyId||policy.receiverExclusiveAttested!==true||policy.apiReadOnlyAttested!==true||
     policy.historyReconciledAttested!==true||policy.apiRegionEligibilityAttested!==true||policy.restrictedEgressAttested!==true)return denied('CONFIGURATION_REQUIRED');
  const apiKey=env.MAKD_BINANCE_PAY_API_KEY?.trim(),secret=env.MAKD_BINANCE_PAY_API_SECRET?.trim(),receiver=env.MAKD_BINANCE_PAY_RECEIVER_UID?.trim();
  if(!apiKey||!secret||!receiver||!/^\d{1,32}$/.test(receiver)||!Number.isSafeInteger(now)||now<=0)return denied('CONFIGURATION_REQUIRED');
  const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
  if(policy.receiverUidSha256!==sha(receiver)||policy.apiKeySha256!==sha(apiKey))return denied('CONFIGURATION_REQUIRED');
  const cutoff=timestamp(policy.cutoffUtc),approved=timestamp(policy.cutoverApprovedAtUtc);
  // Must have been approved before a FUTURE cutover. Runtime is disabled until
  // that instant has passed, and the exact cutoff millisecond remains excluded.
  if(cutoff===null||approved===null||approved>=cutoff||approved>now)return denied('CONFIGURATION_REQUIRED');
  if(now<=cutoff)return denied('CUTOVER_PENDING');
  const v=policy.valuation;
  if(!v||v.mode!=='fixed-approved-usd-per-usdt'||typeof v.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(v.id))return denied('CONFIGURATION_REQUIRED');
  const rateAtoms=decimalAtoms(v.usdPerUsdt,8),from=timestamp(v.validFromUtc),until=timestamp(v.validUntilUtc),valuationApproved=timestamp(v.approvedAtUtc);
  // All time boundaries and rounding are explicit. Reject an expired or future
  // valuation rather than silently presume USD and USDT are interchangeable.
  if(rateAtoms===null||rateAtoms<=0n||rateAtoms>100n*100_000_000n||from===null||until===null||valuationApproved===null||
    from<cutoff||until<=from||valuationApproved>from||valuationApproved>now)return denied('CONFIGURATION_REQUIRED');
  if(now<from||now>=until)return denied('VALUATION_INACTIVE');
  return {ok:true,config:{apiKey,secret,receiver,notBefore:Math.max(cutoff+1,from),cutoff,policyId:v.id,rate:v.usdPerUsdt,rateAtoms,validFrom:from,validUntil:until}};
}
/** Rounded once at a deliberately approved fixed valuation rate. Round half up
 * to USD minor units, not USDT. Exact USDT original is preserved separately.
 */
export function approvedUsdCents(usdtCents:bigint,rateAtoms:bigint):bigint|null{
  if(usdtCents<=0n||rateAtoms<=0n)return null;
  const cents=(usdtCents*rateAtoms+50_000_000n)/100_000_000n;
  return cents>0n&&cents<=999_999_999_999n?cents:null;
}

// Synthetic test values, never used by application entrypoints.
import { createHash } from 'node:crypto';
import { MAKD_CREDIT_COMPANY_ID } from '../../src/domain/makdCreditCompany.ts';
import type { BinancePayCompanyPolicy } from './binancePayPolicy.ts';
export function syntheticPolicy(now:number,rate='1.00',receiver='123456789',apiKey='synthetic-api-key'):BinancePayCompanyPolicy{
  const iso=(delta:number)=>new Date(now+delta).toISOString();
  return {
    companyId:MAKD_CREDIT_COMPANY_ID,enabled:true,
    receiverExclusiveAttested:true,apiReadOnlyAttested:true,historyReconciledAttested:true,apiRegionEligibilityAttested:true,restrictedEgressAttested:true,
    receiverUidSha256:createHash('sha256').update(receiver).digest('hex'),apiKeySha256:createHash('sha256').update(apiKey).digest('hex'),
    cutoverApprovedAtUtc:iso(-3*86_400_000),cutoffUtc:iso(-2*86_400_000),
    valuation:{id:'fixture-policy',mode:'fixed-approved-usd-per-usdt',usdPerUsdt:rate,
      approvedAtUtc:iso(-3*86_400_000),validFromUtc:iso(-2*86_400_000),validUntilUtc:iso(86_400_000)},
  };
}

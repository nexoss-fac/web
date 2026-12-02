import { projectCatalogItem, type LegacyCatalogRow } from '../../src/domain/universalCatalog.ts';
import type { IndustryTemplate } from '../../src/domain/companyIndustries.ts';

export function selectCatalogRepresentation(query: unknown, tenant?: { industryTemplate: IndustryTemplate }) {
  if (query !== 'universal') return { allowed: true as const, represent: (rows: LegacyCatalogRow[]) => rows };
  if (!tenant) return { allowed: false as const };
  const industry = tenant.industryTemplate;
  return { allowed: true as const, represent: (rows: LegacyCatalogRow[]) => rows.map(row => projectCatalogItem(row, industry)) };
}

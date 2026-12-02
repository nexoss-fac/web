import { COMPANY_INDUSTRIES, INDUSTRY_WORKFLOWS, isIndustryTemplate, type IndustryTemplate } from './companyIndustries.ts';
import { getVocabulary } from './industryVocabulary.ts';

// Versioned, descriptive contract. Planned fields are not accepted for persistence.
const EXTENSIONS = {
  food_manufacturing: ['lot', 'expiryDate', 'netWeight'],
  manufacturing: ['material', 'productionUnit'],
  footwear: ['model', 'color', 'gender'],
  commerce: ['presentation'],
  services: ['durationMinutes', 'modality'],
  health: ['presentation', 'supplyClassification'],
  legal: ['serviceModality'],
  accounting: ['billingPeriod'],
  education: ['courseDuration', 'modality'],
  hospitality: ['presentation', 'serviceModality'],
  construction: ['materialUnit', 'serviceModality'],
  agriculture: ['crop', 'harvestLot'],
  other: [],
} as const satisfies Record<IndustryTemplate, readonly string[]>;

export function getSectorSchema(industry: unknown) {
  if (!isIndustryTemplate(industry)) throw new Error('Sector empresarial inválido');
  const v = getVocabulary(industry);
  const definition = COMPANY_INDUSTRIES[industry];
  const family = industry === 'food_manufacturing' || industry === 'manufacturing' ? 'manufacturing' : industry === 'health' ? 'health' : 'core';
  return {
    version: 1 as const,
    industry,
    label: definition.label,
    existingSchemaFamily: family,
    catalog: {
      kind: v.tracksStock ? 'product' : 'service',
      unitOfMeasure: v.unitSingular,
      tracksStock: v.tracksStock,
      variantLabel: v.variant,
      variantRequired: v.isFootwear,
      categories: [...v.categories],
      plannedAttributes: [...EXTENSIONS[industry]],
      advancedAttributesWritable: false,
    },
    workflow: { flow: [...INDUSTRY_WORKFLOWS[industry].flow], records: [...INDUSTRY_WORKFLOWS[industry].records] },
  };
}

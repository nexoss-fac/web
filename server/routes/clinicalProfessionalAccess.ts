export type ClinicalPrincipal = {
  role: string;
  companyId?: string;
  platformUserId?: string;
  industryTemplate?: string;
  healthSpecialty?: string;
};

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** An opt-in for exactly one verified dental owner membership. Never accepts client data. */
export function hasDentalOwnerClinicalGrant(
  principal: ClinicalPrincipal, grant = process.env.NEXOSS_DENTAL_OWNER_CLINICAL_GRANT,
): boolean {
  const { role, companyId, platformUserId, industryTemplate, healthSpecialty } = principal;
  if (role !== 'owner' || industryTemplate !== 'health' || healthSpecialty !== 'dentistry'
      || !companyId || !platformUserId || !uuid.test(companyId) || !uuid.test(platformUserId)) return false;
  return grant === companyId + ':' + platformUserId;
}

export function isClinicalProfessional(principal: ClinicalPrincipal): boolean {
  return principal.role === 'doctor' || hasDentalOwnerClinicalGrant(principal);
}

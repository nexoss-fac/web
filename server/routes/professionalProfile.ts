import type { NeonQueryFunction } from '@neondatabase/serverless';

import { professionalProfileFields, professionalRegistryForWorkspace, projectProfessionalRegistry, type DoctorProfessionalProfile, type ProfessionalRegistry } from '../../src/domain/doctorProfessionalProfile.ts';

type ProfileSql = NeonQueryFunction<false, false>;
type ProfileIdentity = { companyId: string; uid: string };
type ReportIssuer = {
  name: string;
  professionalTitle: string | null;
  specialty: string | null;
  mpps: string | null;
  cmeb: string | null;
  cov: string | null;
};

export function validateProfessionalProfile(body: unknown, registry?: ProfessionalRegistry):
  { ok: true; profile: DoctorProfessionalProfile } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Envía un perfil profesional válido.' };
  }
  const object = body as Record<string, unknown>;
  if (Object.keys(object).some(field => !Object.hasOwn(professionalProfileFields, field))) {
    return { ok: false, error: 'El perfil contiene campos no permitidos.' };
  }
  const result = {} as DoctorProfessionalProfile;
  for (const key of Object.keys(professionalProfileFields) as (keyof DoctorProfessionalProfile)[]) {
    const field = professionalProfileFields[key];
    const raw = object[key];
    if (raw !== undefined && typeof raw !== 'string') {
      return { ok: false, error: `«${field.label}» debe ser texto.` };
    }
    const value = (typeof raw === 'string' ? raw : '').trim();
    if (field.required && !value) {
      return { ok: false, error: `Completa «${field.label}».` };
    }
    if (value.length > field.length || /[\x00-\x1f\x7f]/.test(value)) {
      return { ok: false, error: `«${field.label}» contiene caracteres no permitidos o excede ${field.length} caracteres.` };
    }
    result[key] = value;
  }
  if (registry && result[registry === 'cov' ? 'cmeb' : 'cov']) {
    return { ok: false, error: `El código de este perfil corresponde a ${professionalProfileFields[registry].label}.` };
  }
  return { ok: true, profile: result };
}

export async function readProfessionalProfile(sql: ProfileSql, identity: ProfileIdentity): Promise<DoctorProfessionalProfile | null> {
  const rows = await sql`SELECT full_name AS "fullName", professional_title AS "professionalTitle", specialty, mpps, cmeb, cov
    FROM health_professional_profiles WHERE company_id = ${identity.companyId} AND user_id = ${identity.uid} LIMIT 1`;
  return (rows[0] as DoctorProfessionalProfile | undefined) ?? null;
}

export async function saveProfessionalProfile(
  sql: ProfileSql, identity: ProfileIdentity, profile: DoctorProfessionalProfile, registry: ProfessionalRegistry,
): Promise<DoctorProfessionalProfile> {
  const rows = await sql`INSERT INTO health_professional_profiles (company_id, user_id, full_name, professional_title, specialty, mpps, cmeb, cov)
    VALUES (${identity.companyId}, ${identity.uid}, ${profile.fullName}, ${profile.professionalTitle}, ${profile.specialty}, ${profile.mpps}, ${registry === 'cmeb' ? profile.cmeb : ''}, ${registry === 'cov' ? profile.cov : ''})
    ON CONFLICT (company_id, user_id) DO UPDATE SET
      full_name=EXCLUDED.full_name, professional_title=EXCLUDED.professional_title, specialty=EXCLUDED.specialty,
      mpps=EXCLUDED.mpps,
      cmeb=CASE WHEN ${registry} = 'cmeb' THEN EXCLUDED.cmeb ELSE health_professional_profiles.cmeb END,
      cov=CASE WHEN ${registry} = 'cov' THEN EXCLUDED.cov ELSE health_professional_profiles.cov END,
      updated_at=NOW()
    RETURNING full_name AS "fullName", professional_title AS "professionalTitle", specialty, mpps, cmeb, cov`;
  return rows[0] as DoctorProfessionalProfile;
}

/** Resolve the issuer from the authenticated doctor, never from a submitted credential. */
export async function resolveClinicalIssuer(
  sql: ProfileSql, tenant: ProfileIdentity & { role: string; industryTemplate?: string; healthSpecialty?: string }, legacyName: string,
): Promise<ReportIssuer | null> {
  if (tenant.role !== 'doctor') return legacyName ? {
    name: legacyName, professionalTitle: null, specialty: null, mpps: null, cmeb: null, cov: null,
  } : null;
  const profile = await readProfessionalProfile(sql, tenant);
  const validated = validateProfessionalProfile(profile);
  if (!validated.ok) return null;
  const registry = professionalRegistryForWorkspace(tenant.industryTemplate, tenant.healthSpecialty);
  const { fullName, professionalTitle, specialty, mpps, cmeb, cov } = projectProfessionalRegistry(validated.profile, registry);
  return { name: fullName, professionalTitle, specialty: specialty || null, mpps: mpps || null, cmeb: cmeb || null, cov: cov || null };
}

import type { getNeonSql } from '../db.ts';
import type { PlatformState } from './platformStore.ts';
import type { ControlPlanePool } from './postgresControlPlaneRepository.ts';

type TenantSql = NonNullable<ReturnType<typeof getNeonSql>>;
const DIRECTORY_LIMIT = 500;
const safeId = /^[a-zA-Z0-9_-]{1,64}$/;

/** Internal identities: never serialize these as the appointment-provider response. */
export type ClinicalAppointmentMember = {
  id: string;
  uid: string;
  displayName: string;
};
export type ClinicalAppointmentDirectory = {
  countryCode: string | null;
  members: ClinicalAppointmentMember[];
};
export type ClinicalAppointmentProvider = {
  id: string;
  name: string;
  specialty?: string;
};
type DoctorMembershipRow = {
  country_code: string;
  id: string | null;
  auth_subject: string | null;
  display_name: string | null;
};

const nameOrder = new Intl.Collator('es', { sensitivity: 'base' });
function compareMember(a: ClinicalAppointmentMember, b: ClinicalAppointmentMember): number {
  return nameOrder.compare(a.displayName, b.displayName) || a.id.localeCompare(b.id);
}
function countryCode(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Z]{2}$/.test(value.trim().toUpperCase()) ? value.trim().toUpperCase() : null;
}

/**
 * `companyId` must come from the request's authenticated tenant context. Do not call this
 * for a caller-supplied company ID. The SQL has its own company restriction even after auth.
 */
export async function listPostgresClinicalAppointmentMembers(
  pool: Pick<ControlPlanePool, 'connect'>,
  companyId: string,
): Promise<ClinicalAppointmentDirectory> {
  if (!safeId.test(companyId)) return { countryCode: null, members: [] };
  const client = await pool.connect();
  try {
    const { rows } = await client.query<DoctorMembershipRow>(`
      SELECT c.country_code, doctor.id, doctor.auth_subject, doctor.display_name
      FROM platform_companies c
      LEFT JOIN LATERAL (
        SELECT u.id, u.auth_subject, u.display_name
        FROM company_memberships m
        JOIN platform_users u ON u.id = m.user_id
        WHERE m.company_id = c.id AND m.role = 'doctor' AND m.status = 'active'
          AND u.status = 'active' AND u.auth_provider = 'firebase'
        ORDER BY u.display_name, u.id
        LIMIT ${DIRECTORY_LIMIT}
      ) doctor ON TRUE
      WHERE c.id = $1 AND c.status = 'active'
    `, [companyId]);
    return {
      countryCode: countryCode(rows[0]?.country_code),
      members: rows.flatMap(({ id, auth_subject, display_name }) =>
        id && safeId.test(id) && auth_subject
          ? [{ id, uid: auth_subject, displayName: display_name ?? '' }]
          : []),
    };
  } finally {
    client.release();
  }
}

/** Local demo continues to enforce the same tenant/role boundary; actual production uses PostgreSQL. */
export function listLocalClinicalAppointmentMembers(state: PlatformState, companyId: string): ClinicalAppointmentDirectory {
  const company = state.companies.find(company => company.id === companyId && company.status === 'active');
  if (!company) return { countryCode: null, members: [] };
  const doctors = new Set(state.memberships
    .filter(m => m.companyId === companyId && m.status === 'active' && m.role === 'doctor')
    .map(m => m.userId));
  return {
    countryCode: countryCode(company.countryCode),
    members: state.users.filter(u => u.provider === 'firebase' && doctors.has(u.id) && safeId.test(u.id) && u.subject)
      .map(({ id, subject, displayName }) => ({ id, uid: subject, displayName }))
      .sort(compareMember).slice(0, DIRECTORY_LIMIT),
  };
}

/** Single known clinic zone; multi-zone countries must not be guessed from country. */
export function clinicalAppointmentTimeZone(clinicCountry: string | null): string | undefined {
  return countryCode(clinicCountry) === 'VE' ? 'America/Caracas' : undefined;
}

// Never expose an email typed into a display name or specialty. Keep only UI-safe labels.
function publicLabel(value: unknown): string {
  if (typeof value !== 'string' || /[@\p{Cc}\p{Cf}]/u.test(value)) return '';
  return value.trim().slice(0, 180);
}

type DirectoryDoctor = { id: string; user_id: string | null; full_name: string; specialty: string | null };
type ProfileDoctor = { user_id: string; full_name: string; specialty: string | null };

/**
 * Combines named, active clinical members with this tenant database's active legacy providers.
 * Linked legacy records are only bookable when their clinician's membership is still active.
 * Unlinked directory providers remain valid. Never deduplicate distinct people by name.
 */
export async function listClinicalAppointmentProviders(
  sql: TenantSql,
  companyId: string,
  members: readonly ClinicalAppointmentMember[],
): Promise<ClinicalAppointmentProvider[]> {
  const candidates = members.filter(member => safeId.test(member.id) && typeof member.uid === 'string' && member.uid.length > 0);
  const uids = [...new Set(candidates.map(member => member.uid))];
  const [directoryRows, profileRows] = await Promise.all([
    sql`
      SELECT id, user_id, full_name, specialty
      FROM health_providers
      WHERE role = 'doctor' AND active IS TRUE
      ORDER BY full_name, id
      LIMIT ${DIRECTORY_LIMIT}
    `,
    uids.length ? sql`
      SELECT user_id, full_name, specialty
      FROM health_professional_profiles
      WHERE company_id = ${companyId} AND user_id = ANY(${uids}::text[])
    ` : Promise.resolve([]),
  ]);
  const directory = directoryRows as DirectoryDoctor[];
  const profiles = profileRows as ProfileDoctor[];
  const profilesByUid = new Map(profiles.map(profile => [profile.user_id, profile]));
  const directorByUserId = new Map<string, DirectoryDoctor>();
  for (const doctor of directory) {
    if (doctor.user_id && !directorByUserId.has(doctor.user_id)) directorByUserId.set(doctor.user_id, doctor);
  }
  const result: ClinicalAppointmentProvider[] = [];
  const IDs = new Set<string>();
  function add(id: string, name: string, specialty: string) {
    if (!name || IDs.has(id)) return;
    IDs.add(id);
    result.push({ id, name, ...(specialty ? { specialty } : {}) });
  }
  for (const member of candidates) {
    const profile = profilesByUid.get(member.uid);
    const linkedDoctor = directorByUserId.get(member.uid) || directorByUserId.get(member.id);
    add('member:' + member.id,
      publicLabel(profile?.full_name) || publicLabel(linkedDoctor?.full_name) || publicLabel(member.displayName),
      publicLabel(profile?.specialty) || publicLabel(linkedDoctor?.specialty));
  }
  for (const doctor of directory) {
    if (!doctor.user_id && safeId.test(doctor.id)) {
      add('directory:' + doctor.id, publicLabel(doctor.full_name), publicLabel(doctor.specialty));
    }
  }
  return result.sort((a, b) => nameOrder.compare(a.name, b.name) || a.id.localeCompare(b.id));
}

/** Reject stale/inactive, forged, cross-tenant and unselected provider IDs. */
export function resolveClinicalAppointmentProvider(
  providers: readonly ClinicalAppointmentProvider[],
  selectedId: unknown,
): ClinicalAppointmentProvider | null {
  if (typeof selectedId !== 'string' || !/^(?:member|directory):[a-zA-Z0-9_-]{1,64}$/.test(selectedId)) return null;
  return providers.find(provider => provider.id === selectedId) ?? null;
}

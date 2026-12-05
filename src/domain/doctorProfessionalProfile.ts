import { isDentalWorkspace } from './dentalCatalog.ts';

export type DoctorProfessionalProfile = {
  fullName: string;
  professionalTitle: string;
  specialty: string;
  mpps: string;
  cmeb: string;
  cov: string;
};

export const professionalProfileFields = {
  fullName: { label: 'Nombre profesional', length: 180, required: true },
  professionalTitle: { label: 'Título profesional', length: 180, required: true },
  specialty: { label: 'Especialidad', length: 180, required: false },
  mpps: { label: 'MPPS', length: 40, required: false },
  cmeb: { label: 'CMEB', length: 40, required: false },
  cov: { label: 'COV', length: 40, required: false },
} as const;

export type ProfessionalRegistry = 'cmeb' | 'cov';

export function professionalRegistryForWorkspace(industry: unknown, specialty: unknown): ProfessionalRegistry {
  return isDentalWorkspace(industry, specialty) ? 'cov' : 'cmeb';
}

export function projectProfessionalRegistry(profile: DoctorProfessionalProfile, registry: ProfessionalRegistry): DoctorProfessionalProfile {
  return { ...profile, [registry === 'cov' ? 'cmeb' : 'cov']: '' };
}

export const OPEN_PROFESSIONAL_PROFILE_EVENT = 'nexoss:open-professional-profile';
export const PROFESSIONAL_PROFILE_UPDATED_EVENT = 'nexoss:professional-profile-updated';

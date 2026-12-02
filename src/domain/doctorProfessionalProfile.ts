export type DoctorProfessionalProfile = {
  fullName: string;
  professionalTitle: string;
  specialty: string;
  mpps: string;
  cmeb: string;
};

export const professionalProfileFields = {
  fullName: { label: 'Nombre profesional', length: 180 },
  professionalTitle: { label: 'Título profesional', length: 180 },
  specialty: { label: 'Especialidad', length: 180 },
  mpps: { label: 'MPPS', length: 40 },
  cmeb: { label: 'CMEB', length: 40 },
} as const;

export const OPEN_PROFESSIONAL_PROFILE_EVENT = 'nexoss:open-professional-profile';
export const PROFESSIONAL_PROFILE_UPDATED_EVENT = 'nexoss:professional-profile-updated';

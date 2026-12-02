import type { getNeonSql } from '../db.ts';

const fieldLimits = {
  bloodType: 12,
  allergies: 2000,
  personalHistory: 4000,
  chronicConditions: 4000,
  surgicalHistory: 4000,
  smokingHabits: 1000,
  currentMedications: 4000,
  familyHistory: 4000,
  generalClinicalInfo: 4000,
} as const;

type PatchField = keyof typeof fieldLimits;
type ClinicalHistoryPatch = Partial<Record<PatchField, string>>;
type Sql = NonNullable<ReturnType<typeof getNeonSql>>;

export function validateClinicalHistoryPatch(body: unknown):
  { valid: true; values: ClinicalHistoryPatch } | { valid: false; error: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { valid: false, error: 'Indica los campos clínicos que quieres actualizar.' };
  }
  const entries = Object.entries(body);
  if (entries.length === 0) return { valid: false, error: 'No hay cambios en la historia clínica.' };

  const values: ClinicalHistoryPatch = {};
  for (const [key, input] of entries) {
    if (!Object.hasOwn(fieldLimits, key)) {
      return { valid: false, error: 'Esta opción solo permite actualizar los campos de la historia clínica.' };
    }
    const field = key as PatchField;
    if (typeof input !== 'string' || input.includes('\0') || input.trim().length > fieldLimits[field]) {
      return { valid: false, error: 'Revisa el tipo de contenido y la longitud de los campos clínicos.' };
    }
    values[field] = input.trim();
  }
  return { valid: true, values };
}

export async function updatePatientClinicalHistory(sql: Sql, patientId: string, patch: ClinicalHistoryPatch) {
  // Null means omitted. Empty text deliberately clears a field; COALESCE reads the
  // current row within the atomic UPDATE, so disjoint edits do not overwrite each other.
  const [patient] = await sql`
    UPDATE health_patients
    SET blood_type = COALESCE(${patch.bloodType ?? null}, blood_type),
        allergies = COALESCE(${patch.allergies ?? null}, allergies),
        personal_history = COALESCE(${patch.personalHistory ?? null}, personal_history),
        chronic_conditions = COALESCE(${patch.chronicConditions ?? null}, chronic_conditions),
        surgical_history = COALESCE(${patch.surgicalHistory ?? null}, surgical_history),
        smoking_habits = COALESCE(${patch.smokingHabits ?? null}, smoking_habits),
        current_medications = COALESCE(${patch.currentMedications ?? null}, current_medications),
        family_history = COALESCE(${patch.familyHistory ?? null}, family_history),
        general_clinical_info = COALESCE(${patch.generalClinicalInfo ?? null}, general_clinical_info),
        updated_at = NOW()
    WHERE id = ${patientId}
    RETURNING id, patient_number, first_name, last_name, blood_type, allergies, personal_history,
              chronic_conditions, surgical_history, smoking_habits, current_medications,
              family_history, general_clinical_info, updated_at
  `;
  return patient ?? null;
}

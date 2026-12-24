import { DentalPlanPanel } from './DentalPlanPanel';
import { DentalEvaluationPanel } from './DentalEvaluationPanel';
import { PatientBloodTypeSelect } from './PatientBloodTypeSelect';
import { PatientBirthdaysNotice } from './PatientBirthdaysNotice';
import { ageAtIssue, describeExamMeasures, examMeasureFields, insertReportList, mergeExamMeasureLines, type ExamMeasures } from './clinicalReportEditor';
import { ClinicQuoteEditor } from './ClinicBilling';
import { MedicationCatalogSuggestions } from './MedicationCatalogSuggestions';
import { hasUnfilledPrescriptionSlots, prescriptionDoseFormats, prescriptionFrequencyFormats } from '../../domain/clinicalMedicationCatalog';
import { DentalOdontogramPanel } from './DentalOdontogramPanel';
import { DentalStudiesPanel } from './DentalStudiesPanel';
import { ClinicalDictation } from './ClinicalDictation';
import { DentalCatalogPanel, type OpenDentalCatalog } from './DentalCatalogPanel';
import type { DentalService } from '../../domain/dentalCatalog';
import React, { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react';
import { CalendarDays, ClipboardPlus, FileText, FlaskConical, HeartPulse, Plus, Printer, Search, Stethoscope, Users, Wallet, X } from 'lucide-react';
import { openClinicalReportPrint } from './clinicalReportPrint';
import { addClinicalReportOutline, addIndicationSection, clinicalHistoryKeys, patientClinicalHistory, printableClinicalDocument, recentMedicationNames, removeEmptyClinicalReportHeadings, removeEmptyIndicationSections } from './clinicalWorkflow';
import { clinicalHabitNames, clinicalHabitStatusChoices, isIntermedMedicalHistory, personalHistoryChoices, readGuidedConditions, readGuidedHabits, writeGuidedConditions, writeGuidedHabits } from './clinicalWorkflow';
import { useCompanyDocumentIdentity } from '../../hooks/useCompanyDocumentIdentity';
const InventoryManager = lazy(() => import('../inventory/InventoryManager').then((module) => ({ default: module.InventoryManager })));

type Patient = { id: string; patient_number: string; first_name: string; last_name: string; birth_date?: string; phone?: string; email?: string };
type Section = 'patients' | 'appointments' | 'payments' | 'inventory' | 'reports' | 'dental';
type RecordData = { patient: Record<string, any>; appointments: any[]; consultations: any[]; prescriptions: any[]; examOrders: any[]; reports: any[]; payments: any[]; aestheticHistories: any[] };
type FormKind = 'patient' | 'appointment' | 'consultation' | 'prescription' | 'examOrder' | 'report' | 'payment' | 'aestheticHistory' | 'clinicalHistory';

const sectionLabels: Record<Section, string> = { patients: 'Pacientes', appointments: 'Citas', payments: 'Pagos', inventory: 'Inventario', reports: 'Reportes', dental: 'Servicios dentales' };
type Field = { key: string; label: string; type?: string; required?: boolean; wide?: boolean };
const baseFormFields: Record<Exclude<FormKind, 'clinicalHistory'>, Field[]> = {
  patient: [
    { key: 'firstName', label: 'Nombre', required: true }, { key: 'lastName', label: 'Apellido', required: true },
    { key: 'birthDate', label: 'Fecha de nacimiento', type: 'date' }, { key: 'nationalId', label: 'Cédula / documento' }, { key: 'occupation', label: 'Ocupación' }, { key: 'gender', label: 'Género' }, { key: 'phone', label: 'Teléfono' },
    { key: 'email', label: 'Correo', type: 'email' }, { key: 'address', label: 'Dirección', wide: true },
    { key: 'emergencyContactName', label: 'Contacto de emergencia' }, { key: 'emergencyContactPhone', label: 'Teléfono de emergencia' },
    { key: 'bloodType', label: 'Tipo de sangre' }, { key: 'allergies', label: 'Alergias conocidas', wide: true }, { key: 'personalHistory', label: 'Antecedentes personales', wide: true }, { key: 'chronicConditions', label: 'Enfermedades crónicas', wide: true }, { key: 'surgicalHistory', label: 'Antecedentes quirúrgicos', wide: true }, { key: 'smokingHabits', label: 'Hábitos tabáquicos', wide: true }, { key: 'currentMedications', label: 'Medicamentos actuales', wide: true }, { key: 'familyHistory', label: 'Antecedentes familiares', wide: true }, { key: 'generalClinicalInfo', label: 'Información clínica general', wide: true },
  ],
  appointment: [{ key: 'startsAt', label: 'Fecha y hora', type: 'datetime-local', required: true }, { key: 'providerName', label: 'Profesional', required: true }, { key: 'durationMinutes', label: 'Duración en minutos', type: 'number' }, { key: 'reason', label: 'Motivo', wide: true }],
  consultation: [{ key: 'providerName', label: 'Profesional responsable', required: true }, { key: 'reason', label: 'Motivo', wide: true }, { key: 'symptoms', label: 'Síntomas', wide: true }, { key: 'findings', label: 'Hallazgos', wide: true }, { key: 'diagnosis', label: 'Diagnóstico', wide: true }, { key: 'treatmentPlan', label: 'Plan de tratamiento', wide: true }, { key: 'internalNotes', label: 'Notas internas (no se incluyen en el informe del paciente)', wide: true }],
  prescription: [{ key: 'providerName', label: 'Profesional', required: true }, { key: 'medicationName', label: 'Medicamento', required: true }, { key: 'dosage', label: 'Dosis' }, { key: 'frequency', label: 'Frecuencia' }, { key: 'duration', label: 'Duración' }, { key: 'instructions', label: 'Indicaciones', wide: true }],
  examOrder: [{ key: 'providerName', label: 'Profesional', required: true }, { key: 'examName', label: 'Examen', required: true }, { key: 'instructions', label: 'Indicaciones', wide: true }],
  report: [{ key: 'providerName', label: 'Profesional', required: true }, { key: 'title', label: 'Título del informe', required: true }, { key: 'content', label: 'Contenido que se entregará al paciente', required: true, wide: true }],
  payment: [{ key: 'concept', label: 'Concepto', required: true }, { key: 'amount', label: 'Monto', type: 'number', required: true }, { key: 'currency', label: 'Moneda' }, { key: 'method', label: 'Método de pago' }, { key: 'status', label: 'Estado' }, { key: 'notes', label: 'Notas', wide: true }],
  aestheticHistory: [{ key: 'treatmentType', label: 'Tipo de tratamiento', required: true }, { key: 'skinType', label: 'Tipo de piel' }, { key: 'treatedArea', label: 'Zona tratada' }, { key: 'productAllergies', label: 'Alergias a productos', wide: true }, { key: 'contraindications', label: 'Contraindicaciones', wide: true }, { key: 'previousTreatments', label: 'Tratamientos previos', wide: true }, { key: 'productsUsed', label: 'Productos utilizados', wide: true }, { key: 'technique', label: 'Técnica aplicada', wide: true }, { key: 'observations', label: 'Observaciones', wide: true }, { key: 'aftercareRecommendations', label: 'Recomendaciones posteriores', wide: true }],
};

const clinicalFields = new Set<string>(clinicalHistoryKeys);
const formFields: Record<FormKind, Field[]> = {
  ...baseFormFields,
  clinicalHistory: baseFormFields.patient.filter(({ key }) => clinicalFields.has(key)),
};
const titles: Record<FormKind, string> = {
  patient: 'Nuevo paciente', appointment: 'Nueva cita', consultation: 'Nueva consulta',
  prescription: 'Nuevo récipe', examOrder: 'Orden de exámenes', report: 'Nuevo informe para el paciente',
  payment: 'Registrar pago', aestheticHistory: 'Nueva historia estética', clinicalHistory: 'Completar historia médica',
};
const childRoutes = {
  appointment: 'appointments', consultation: 'consultations', prescription: 'prescriptions', examOrder: 'exam-orders',
  report: 'reports', payment: 'payments', aestheticHistory: 'aesthetic-histories', clinicalHistory: 'clinical-history',
};
type FormGroup = { label?: string; fields: Field[] };
function formGroups(kind: FormKind): FormGroup[] {
  const fields = formFields[kind];
  const subset = (keys: string[]) => keys.map(key => fields.find(f => f.key === key)!);
  if (kind === 'patient') return [
    { label: 'Identificación y contacto', fields: fields.filter(f => !clinicalFields.has(f.key)) },
    ...formGroups('clinicalHistory'),
  ];
  if (kind === 'clinicalHistory') return [
    { label: 'Datos para la consulta', fields: subset(['bloodType', 'allergies', 'currentMedications']) },
    { label: 'Antecedentes y hábitos', fields: subset(['personalHistory', 'chronicConditions', 'surgicalHistory', 'familyHistory', 'smokingHabits']) },
    { label: 'Resumen clínico', fields: subset(['generalClinicalInfo']) },
  ];
  if (kind === 'consultation') return [
    { label: 'Valoración', fields: subset(['providerName', 'reason', 'symptoms', 'findings']) },
    { label: 'Evaluación y plan', fields: subset(['diagnosis', 'treatmentPlan']) },
    { label: 'Uso interno', fields: subset(['internalNotes']) },
  ];
  return [{ fields }];
}

type ActiveProfessional = { fullName: string; professionalTitle: string; specialty: string; mpps: string; cmeb: string; cov: string };
const clinicalDictationFieldLimits: Record<string, number> = {
  reason: 2000, allergies: 2000, smokingHabits: 1000, internalNotes: 6000,
};
function availableDictationCharacters(field: string, existing = ''): number {
  return Math.max(0, (clinicalDictationFieldLimits[field] ?? 4000) - existing.length - (existing ? 1 : 0));
}
const isClinicalIssuance = (kind: FormKind | null) => kind === 'report' || kind === 'prescription' || kind === 'examOrder' || kind === 'consultation';
export const HealthWorkspace: React.FC<{ canManagePayments?: boolean; canManageInventory?: boolean; companyName?: string; companyId?: string; isDoctor?: boolean }> = ({ canManagePayments = true, canManageInventory = true, companyName, companyId, isDoctor = false }) => {
  const brand = useCompanyDocumentIdentity();
  const [professional, setProfessional] = useState<ActiveProfessional | null>(null);
  const [section, setSection] = useState<Section>('patients');
  const [patients, setPatients] = useState<Patient[]>([]);
  const [birthdayRevision, refreshBirthdays] = useState(0);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [record, setRecord] = useState<RecordData | null>(null);
  const [examMeasures, setExamMeasures] = useState<ExamMeasures>({});
  const reportEditor = useRef<HTMLTextAreaElement>(null);
  const [editingReport, setEditingReport] = useState<{ id: string; revision: number; companyId: string } | null>(null);
  const [formKind, setFormKind] = useState<FormKind | null>(null);
  const [dentalRecordView, setDentalRecordView] = useState<{ patientId: string; view: 'chart' | 'studies' | 'evaluation' | 'plan' } | null>(null);
  const [dictationField, setDictationField] = useState<string | null>(null);
  useEffect(() => { setDictationField(null); }, [formKind]);
  const [form, setForm] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [formPatient, setFormPatient] = useState<{ id: string; name: string } | null>(null);
  const [initialHistory, setInitialHistory] = useState<Record<string, string>>({});
  const [recordLoading, setRecordLoading] = useState(false);
  const [formError, setFormError] = useState('');
  const activePatient = useRef('');
  const recordRequest = useRef<AbortController | null>(null);
  const modalTitleId = useId();
  const indicationInput = useRef<HTMLTextAreaElement | null>(null);

  const headers = useCallback(() => ({ 'Content-Type': 'application/json', 'x-company-id': companyId || localStorage.getItem('nexoss_active_company_id') || '' }), [companyId]);
  const [dentalCatalog, setDentalCatalog] = useState<OpenDentalCatalog | null>(null);
  useEffect(() => {
    setDentalCatalog(null);
    setSection(current => current === 'dental' ? 'patients' : current);
    const request = new AbortController();
    void fetch('/api/health/dental-catalog', { headers: headers(), signal: request.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) return;
        const result = await response.json();
        if (!request.signal.aborted && result.enabled === true) setDentalCatalog(result);
      }).catch(() => {});
    return () => request.abort();
  }, [headers]);
  const guidedMedicalHistory = isIntermedMedicalHistory(companyName, isDoctor, Boolean(dentalCatalog));
  const guidedHistoryForm = guidedMedicalHistory && formKind === 'clinicalHistory';
  const selectedConditions = readGuidedConditions(form.chronicConditions ?? '');
  const selectedHabits = readGuidedHabits(form.smokingHabits ?? '');

  const saveDentalCatalog = async (services: DentalService[], revision: number) => {
    const response = await fetch('/api/health/dental-catalog', {
      method: 'PUT', headers: headers(), body: JSON.stringify({ services, revision }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo guardar el catálogo.');
    setDentalCatalog(result);
  };
  const activeDentalServices = dentalCatalog?.services.filter(service => service.active) ?? [];
  useEffect(() => {
    setProfessional(null);
    if (!isDoctor) return;
    let request: AbortController | null = null;
    const load = async () => {
      request?.abort();
      const next = new AbortController();
      request = next;
      try {
        const response = await fetch('/api/health/professional-profile', { headers: headers(), signal: next.signal, cache: 'no-store' });
        const data = await response.json();
        if (!next.signal.aborted) setProfessional(response.ok && data.complete ? data.profile : null);
      } catch { if (!next.signal.aborted) setProfessional(null); }
    };
    const refresh = (event: Event) => {
      const changedCompany = (event as CustomEvent<{ companyId?: string }>).detail?.companyId;
      if (!changedCompany || changedCompany === headers()['x-company-id']) void load();
    };
    void load();
    window.addEventListener('nexoss:professional-profile-updated', refresh);
    return () => { request?.abort(); window.removeEventListener('nexoss:professional-profile-updated', refresh); };
  }, [headers, isDoctor]);
  const loadPatients = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await fetch('/api/health/patients', { headers: headers() }); const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo cargar la lista de pacientes.');
      setPatients(data.patients || []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo cargar la lista de pacientes.'); }
    finally { setLoading(false); }
  }, [headers]);

  const loadRecord = useCallback(async (patientId: string) => {
    recordRequest.current?.abort();
    const request = new AbortController();
    recordRequest.current = request;
    activePatient.current = patientId;
    setSelectedId(patientId); setRecord(null); setError(''); setRecordLoading(true);
    try {
      const response = await fetch(`/api/health/patients/${encodeURIComponent(patientId)}/record`, { headers: headers(), signal: request.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo abrir el expediente.');
      if (recordRequest.current === request && String(data.patient?.id) === patientId) setRecord(data);
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudo abrir el expediente.');
    } finally {
      if (recordRequest.current === request) setRecordLoading(false);
    }
  }, [headers]);

  useEffect(() => {
    void loadPatients();
    return () => { recordRequest.current?.abort(); };
  }, [loadPatients]);
  const openForm = (kind: FormKind) => {
    setEditingReport(null);
    setExamMeasures({});
    setDictationField(null);
    if (kind !== 'patient' && (!record || record.patient.id !== selectedId)) return;
    setFormError('');
    setFormPatient(kind === 'patient' || !record ? null : {
      id: record.patient.id, name: [record.patient.first_name, record.patient.last_name].filter(Boolean).join(' '),
    });
    const initial = kind === 'clinicalHistory' && record ? patientClinicalHistory(record.patient)
      : kind === 'payment' ? { currency: 'USD', status: 'paid' }
      : kind === 'appointment' ? { durationMinutes: '30' } : kind === 'report' ? { title: 'Informe' } : {};
    setInitialHistory(kind === 'clinicalHistory' ? initial : {});
    setForm(initial);
    setFormKind(kind);
  };
  const canEditReport = (item: Record<string, any>) => isDoctor && item.can_edit === true
    && typeof item.id === 'string' && Number.isInteger(item.revision);
  const openReportEdit = (item: Record<string, any>) => {
    const tenantId = headers()['x-company-id'];
    if (!canEditReport(item) || !tenantId || item.patient_id !== selectedId || record?.patient.id !== selectedId) return;
    openForm('report');
    setEditingReport({ id: item.id, revision: item.revision, companyId: tenantId });
    setForm({ title: item.title, content: item.patient_visible_content });
  };
  const setField = (key: string, value: string) => setForm(current => ({ ...current, [key]: value }));
  const saveForm = async (event: React.FormEvent) => {
    event.preventDefault(); if (!formKind || saving) return;
    if (formKind !== 'patient' && (!formPatient || activePatient.current !== formPatient.id)) {
      setFormError('El expediente activo cambió. Vuelve a abrir el formulario desde el paciente correcto.');
      return;
    }
    const patientForm = formKind === 'patient';
    const editingHistory = formKind === 'clinicalHistory';
    const reportEdit = formKind === 'report' ? editingReport : null;
    if (reportEdit && reportEdit.companyId !== headers()['x-company-id']) {
      setFormError('Cambió la clínica activa. Vuelve a abrir el expediente correcto.');
      return;
    }
    if (isDoctor && isClinicalIssuance(formKind) && !professional) {
      setFormError('Completa tu perfil profesional antes de emitir el documento.');
      return;
    }
    if (guidedHistoryForm && ((form.chronicConditions?.trim().length ?? 0) > 4000 || (form.smokingHabits?.trim().length ?? 0) > 1000)) {
      setFormError('Los antecedentes seleccionados y las notas exceden el espacio disponible. Acorta las notas antes de guardar.');
      return;
    }
    const payload: Record<string, unknown> = editingHistory
      ? Object.fromEntries(clinicalHistoryKeys.filter(key => (form[key] ?? '') !== (initialHistory[key] ?? '')).map(key => [key, form[key] ?? '']))
      : { ...form };
    if (isDoctor && isClinicalIssuance(formKind)) delete payload.providerName;
    if (formKind === 'prescription' && hasUnfilledPrescriptionSlots(payload.dosage,payload.frequency,payload.duration,payload.instructions)) {
      setFormError('Completa o quita los espacios en blanco de las sugerencias antes de guardar el récipe.'); return;
    }
    if (formKind === 'report') {
      const measures = describeExamMeasures(examMeasures);
      if (measures.error) { setFormError(measures.error); return; }
      payload.content = removeEmptyClinicalReportHeadings(mergeExamMeasureLines(typeof payload.content === 'string' ? payload.content : '', measures.lines));
      if (!payload.content) { setFormError('Escribe el contenido que se entregará al paciente.'); return; }
    }
    if (typeof payload.instructions === 'string') payload.instructions = removeEmptyIndicationSections(payload.instructions);
    if (editingHistory && Object.keys(payload).length === 0) {
      setFormError('No hay cambios para guardar.'); return;
    }
    setSaving(true); setFormError('');
    try {
      const endpoint = patientForm ? '/api/health/patients'
        : `/api/health/patients/${encodeURIComponent(formPatient!.id)}/${childRoutes[formKind]}${reportEdit ? '/' + encodeURIComponent(reportEdit.id) : ''}`;
      for (const field of ['durationMinutes', 'amount']) if (typeof payload[field] === 'string' && payload[field]) payload[field] = Number(payload[field]);
      const response = await fetch(endpoint, { method: editingHistory || reportEdit ? 'PATCH' : 'POST', headers: headers(), body: JSON.stringify(reportEdit ? { title: payload.title, content: payload.content, revision: reportEdit.revision } : payload) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo guardar el registro.');
      setFormKind(null);
      if (patientForm) { refreshBirthdays(revision => revision + 1); await loadPatients(); if (data.patient?.id) await loadRecord(data.patient.id); }
      else if (formPatient && activePatient.current === formPatient.id) await loadRecord(formPatient.id);
    } catch (cause) { setFormError(cause instanceof Error ? cause.message : 'No se pudo guardar el registro.'); }
    finally { setSaving(false); }
  };

  const printDocument = (kind: 'reports' | 'prescriptions' | 'examOrders', item: Record<string, any>) => {
    setError('');
    if (!record || record.patient.id !== selectedId || (item.patient_id && item.patient_id !== selectedId)) return;
    const document = printableClinicalDocument(kind, item);
    if (!document.content) return;
    const tenantId = headers()['x-company-id'];
    const matches = brand.companyId === tenantId && Boolean(tenantId);
    const issued = new Date(item.issued_at || item.ordered_at || item.created_at || '');
    const revised = new Date(item.revised_at || '');
    const ok = openClinicalReportPrint({
      ...document,
      companyName: matches ? brand.companyName || companyName : companyName,
      companyLogo: matches ? brand.logoUrl : undefined,
      companyAddress: kind === 'reports' && matches ? brand.printAddress : undefined,
      patientName: [record.patient.first_name, record.patient.last_name].filter(Boolean).join(' '),
      patientId: record.patient.patient_number,
      patientNationalId: kind === 'reports' ? record.patient.national_id : undefined,
      patientPhone: kind === 'reports' ? record.patient.phone : undefined,
      patientAge: kind === 'reports' ? ageAtIssue(record.patient.birth_date, issued) : undefined,
      date: Number.isFinite(issued.getTime()) ? issued.toLocaleDateString('es-VE') : undefined,
      revisedDate: kind === 'reports' && Number.isFinite(revised.getTime()) ? revised.toLocaleDateString('es-VE') : undefined,
      professional: item.provider_name,
      professionalTitle: item.provider_title,
      professionalSpecialty: item.provider_specialty,
      professionalMpps: item.provider_mpps,
      professionalCmeb: item.provider_cmeb,
      professionalCov: item.provider_cov,
    });
    if (!ok) setError('No se pudo abrir la vista de impresión. Permite las ventanas emergentes de NEXOSS y vuelve a intentar.');
  };
  const editReportButton = (item: Record<string, any>) => canEditReport(item) && (
    <button type="button" onClick={() => openReportEdit(item)}
      className="rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900">Editar informe</button>
  );
  const medicationOptions = formKind === 'prescription' && formPatient?.id === record?.patient.id
    ? recentMedicationNames(record?.prescriptions || []) : [];
  const draftIndicationOptions = formKind === 'prescription' ? (['Cómo usar', 'Vía de administración', 'Precauciones', 'Cuándo contactar a la clínica', 'Seguimiento'] as const)
    : (['Preparación', 'Qué llevar', 'Seguimiento'] as const);
  const fieldClass = 'w-full rounded-lg border border-slate-300 px-3 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700';

  const patient = record?.patient;
  const textValue = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  const birthDate = textValue(patient?.birth_date).match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/);
  const patientDetails = patient ? [
    ['N.º de historia', textValue(patient.patient_number)],
    ['Cédula / documento', textValue(patient.national_id)],
    ['Fecha de nacimiento', birthDate ? `${birthDate[3]}/${birthDate[2]}/${birthDate[1]}` : ''],
    ['Edad', ageAtIssue(patient.birth_date, new Date())],
    ['Género', textValue(patient.gender)],
    ['Ocupación', textValue(patient.occupation)],
    ['Teléfono', textValue(patient.phone)],
    ['Correo', textValue(patient.email)],
    ['Dirección', textValue(patient.address)],
    ['Contacto de emergencia', textValue(patient.emergency_contact_name)],
    ['Teléfono de emergencia', textValue(patient.emergency_contact_phone)],
  ] : [];
  const filtered = patients.filter((patient) => `${patient.patient_number} ${patient.first_name} ${patient.last_name} ${patient.phone || ''}`.toLocaleLowerCase('es').includes(query.toLocaleLowerCase('es')));
  const openButtons: Array<{ kind: FormKind; label: string; icon: typeof Stethoscope }> = [
    { kind: 'appointment', label: 'Nueva cita', icon: CalendarDays }, { kind: 'consultation', label: 'Nueva consulta', icon: Stethoscope }, { kind: 'prescription', label: 'Nuevo récipe', icon: ClipboardPlus },
    { kind: 'examOrder', label: 'Nueva orden', icon: FlaskConical }, { kind: 'aestheticHistory', label: 'Historia estética', icon: HeartPulse }, { kind: 'report', label: 'Nuevo informe', icon: FileText },
  ];
  const recordLists: Array<{ key: Exclude<keyof RecordData, 'patient'>; title: string; kind?: FormKind; empty: string }> = [
    { key: 'consultations', title: 'Historial de consultas', kind: 'consultation', empty: 'Todavía no hay consultas registradas.' },
    { key: 'prescriptions', title: 'Récipes', kind: 'prescription', empty: 'Todavía no hay recetas emitidas.' },
    { key: 'examOrders', title: 'Órdenes de exámenes', kind: 'examOrder', empty: 'Todavía no hay órdenes de exámenes.' },
    { key: 'reports', title: 'Informes', kind: 'report', empty: 'Todavía no hay informes.' },
    { key: 'aestheticHistories', title: 'Historias estéticas', kind: 'aestheticHistory', empty: 'Todavía no hay tratamientos estéticos registrados.' },
  ];

  return <div className="min-h-full bg-[#f8f7f4] p-4 text-slate-900 sm:p-7"><div className="mx-auto max-w-6xl space-y-6">
    <header className="flex flex-wrap items-center justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-widest text-teal-800">Espacio clínico</p><h1 className="mt-1 text-2xl font-semibold">{dentalCatalog ? 'Odontología' : 'Salud y bienestar'}</h1><p className="mt-1 text-sm text-slate-600">Pacientes, citas y documentación clínica de esta empresa.</p></div><button onClick={() => openForm('patient')} className="rounded-lg bg-[#102b4c] px-4 py-2.5 text-sm font-semibold text-white"><Plus className="mr-1 inline h-4 w-4" />Nuevo paciente</button></header>
    <nav className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">{(Object.keys(sectionLabels) as Section[]).filter((item) => (canManagePayments || item !== 'payments') && (canManageInventory || item !== 'inventory') && (dentalCatalog || item !== 'dental')).map((item) => <button key={item} onClick={() => setSection(item)} className={`rounded-lg px-3 py-2 text-sm ${section === item ? 'bg-[#102b4c] text-white' : 'bg-white text-slate-700'}`}>{sectionLabels[item]}</button>)}</nav>
    {error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}
    {section === 'patients' && companyId && <PatientBirthdaysNotice key={companyId} companyId={companyId} revision={birthdayRevision} onOpenPatient={loadRecord} />}
    {section === 'patients' && <div className="grid gap-5 lg:grid-cols-[300px_1fr]">
      <aside className="rounded-xl border border-slate-200 bg-white p-4"><label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3"><Search className="h-4 w-4 text-slate-400" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar paciente" className="w-full py-2 text-sm outline-none" /></label><div className="mt-3 max-h-[65vh] space-y-1 overflow-y-auto">{loading ? <p className="p-3 text-sm text-slate-500">Cargando pacientes…</p> : filtered.map((patient) => <button key={patient.id} onClick={() => void loadRecord(patient.id)} className={`w-full rounded-lg p-3 text-left ${selectedId === patient.id ? 'bg-teal-50 ring-1 ring-teal-300' : 'hover:bg-slate-50'}`}><strong className="block text-sm">{patient.last_name}, {patient.first_name}</strong><span className="text-xs text-slate-500">{patient.patient_number} · {patient.phone || 'Sin teléfono'}</span></button>)}</div></aside>
      <main className="min-w-0">{!record ? <div className="flex min-h-72 flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white text-center"><Users className="h-8 w-8 text-slate-400" /><h2 className="mt-3 font-semibold">{recordLoading ? 'Cargando expediente…' : 'Selecciona un paciente'}</h2><p className="mt-1 text-sm text-slate-500">{recordLoading ? 'Espera mientras abrimos el expediente.' : 'Abre un expediente o registra un paciente nuevo.'}</p></div> : <div className="space-y-6">
        <section className="rounded-xl border border-slate-200 bg-white p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-2xl font-medium">{record.patient.first_name} {record.patient.last_name}</h2></div><span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800">Expediente clínico</span></div>
        <section aria-label="Datos del paciente" className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <h3 className="text-sm font-semibold">Datos del paciente</h3>
          <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
            {patientDetails.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs font-medium text-slate-600">{label}</dt>
                <dd className="break-words whitespace-pre-wrap text-sm text-slate-900">{value || 'No registrado'}</dd>
              </div>
            ))}
          </dl>
        </section>
        <div className="mt-4 rounded-lg border border-slate-200 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">Historia médica</h3><button type="button" onClick={() => openForm('clinicalHistory')} className="rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900">Completar historia médica</button></div><p className="mt-2 whitespace-pre-wrap text-sm text-slate-600">{record.patient.general_clinical_info || 'Sin información clínica general.'}</p>{record.patient.allergies && <p className="mt-2 text-sm text-amber-800"><strong>Alergias:</strong> {record.patient.allergies}</p>}{record.patient.current_medications && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700"><strong>Medicamentos actuales:</strong> {record.patient.current_medications}</p>}</div><div className="mt-4 flex flex-wrap gap-2">{openButtons.map(({ kind, label, icon: Icon }) => <button key={kind} onClick={() => openForm(kind)} className="rounded-lg bg-[#102b4c] px-3.5 py-2.5 text-sm font-semibold text-white"><Icon className="mr-1.5 inline h-4 w-4" />{label}</button>)}</div></section>
        {companyId && record.patient.id === selectedId && !dentalCatalog && (isDoctor || canManagePayments) && <ClinicQuoteEditor key={companyId + '/' + selectedId} companyId={companyId} patient={{id:selectedId,name:[record.patient.first_name,record.patient.last_name].filter(Boolean).join(' ')}} services={activeDentalServices.map(s=>s.name)} />}
        {guidedMedicalHistory && companyId && record.patient.id === selectedId && <p className="text-sm text-slate-600">Para adjuntar fotos o resultados, usa los estudios médicos privados de este expediente.</p>}
        {companyId && record.patient.id === selectedId && <DentalStudiesPanel medical companyId={companyId} patientId={selectedId} visits={record.consultations} />}
        {dentalCatalog && companyId && record.patient.id === selectedId && <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="font-semibold">Expediente odontológico</h3>
          <div className="flex flex-wrap gap-2">
            {(['chart', 'studies', 'evaluation', 'plan'] as const).map(view => {
              const opened = dentalRecordView?.patientId === selectedId && dentalRecordView.view === view;
              return <button key={view} type="button" aria-expanded={opened} className="rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900" onClick={() => setDentalRecordView(opened ? null : { patientId: selectedId, view })}>{view === 'chart' ? 'Odontograma' : view === 'studies' ? 'Fotos y radiografías' : view === 'evaluation' ? 'Evaluación odontológica' : 'Plan por etapas y acta'}</button>;
            })}
          </div>
          {dentalRecordView?.patientId === selectedId && dentalRecordView.view === 'chart' && <DentalOdontogramPanel key={companyId + ':' + selectedId} companyId={companyId} patientId={selectedId} isDoctor={isDoctor}
            renderDictation={formKind ? undefined : ({fieldKey, append, maxLength}) => <ClinicalDictation key={fieldKey} contextKey={companyId + ':' + selectedId + ':' + fieldKey} label="Observación odontológica" maxLength={maxLength} onApply={append} />} />}
          {dentalRecordView?.patientId === selectedId && dentalRecordView.view === 'evaluation' && <DentalEvaluationPanel companyId={companyId} patientId={selectedId} isDoctor={isDoctor} />}
          {dentalRecordView?.patientId === selectedId && dentalRecordView.view === 'plan' && <DentalPlanPanel key={companyId+'/'+selectedId} companyId={companyId} patientId={selectedId} isDoctor={isDoctor} brandLoading={brand.loading}
            services={activeDentalServices.map(s=>s.name)} print={{companyName:brand.companyId===companyId?brand.companyName||companyName:companyName,logo:brand.companyId===companyId?brand.logoUrl:undefined,address:brand.companyId===companyId?brand.printAddress:undefined,patientName:[record.patient.first_name,record.patient.last_name].filter(Boolean).join(' '),historyNumber:record.patient.patient_number||'',document:record.patient.national_id}} />}
          {dentalRecordView?.patientId === selectedId && dentalRecordView.view === 'studies' && <DentalStudiesPanel key={companyId + ':' + selectedId} companyId={companyId} patientId={selectedId} visits={record.consultations} />}
        </section>}
        {recordLists.map(({ key, title, kind, empty }) => <section key={key}><div className="mb-2 flex items-center justify-between"><h3 className="font-semibold">{title}</h3>{kind && <button onClick={() => openForm(kind)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">Nueva entrada</button>}</div>{record[key].length === 0 ? <p className="text-sm text-slate-500">{empty}</p> : <div className="space-y-2">{record[key].map((item: any) => <article key={item.id} className="rounded-lg border border-slate-200 bg-white p-3"><strong className="text-sm">{item.title || item.medication_name || item.exam_name || item.treatment_type || item.diagnosis || item.reason || 'Registro'}</strong><p className="mt-1 whitespace-pre-wrap text-sm text-slate-600">{item.patient_visible_content || item.aftercare_recommendations || item.observations || item.instructions || item.findings || item.treatment_plan || item.symptoms || item.status || ''}</p><div className="mt-2 flex flex-wrap items-center justify-between gap-2"><small className="text-slate-600">{new Date(item.issued_at || item.ordered_at || item.consulted_at || item.starts_at || item.created_at).toLocaleString()}</small>{key === 'reports' && editReportButton(item)}{(key === 'reports' || key === 'prescriptions' || key === 'examOrders') && printableClinicalDocument(key, item).content && <button type="button" disabled={brand.loading} onClick={() => printDocument(key, item)} className="rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900"><Printer className="mr-1 inline h-4 w-4" />Vista de impresión</button>}</div></article>)}</div>}</section>)}
      </div>}</main>
    </div>}
    {section === 'dental' && dentalCatalog && <DentalCatalogPanel catalog={dentalCatalog} canEdit={canManagePayments && !isDoctor} save={saveDentalCatalog} />}
    {section === 'appointments' && <RecordSection title="Citas" records={record?.appointments || []} empty="Selecciona un paciente en Pacientes para ver o registrar citas." onAdd={() => record && openForm('appointment')} />}
    {canManagePayments && section === 'payments' && <RecordSection title="Pagos" records={record?.payments || []} empty="Selecciona un paciente en Pacientes para ver o registrar pagos." onAdd={() => record && openForm('payment')} />}
    {canManageInventory && section === 'inventory' && <Suspense fallback={<p className="text-sm text-slate-500">Cargando inventario…</p>}><InventoryManager /></Suspense>}
    {section === 'reports' && <div className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="font-semibold">Informes clínicos</h2><p className="mt-2 text-sm text-slate-600">Los informes se conservan separados de las notas internas de consulta. Solo se imprime el contenido marcado para el paciente.</p>{record && <button type="button" onClick={() => openForm('report')} className="mt-3 rounded-lg bg-[#102b4c] px-4 py-2 text-sm font-semibold text-white">Nuevo informe</button>}{record?.reports.map(item => <article key={item.id} className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3"><strong>{item.title || 'Informe clínico'}</strong>{editReportButton(item)}{item.patient_visible_content && <button type="button" disabled={brand.loading} onClick={() => printDocument('reports', item)} className="rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900"><Printer className="mr-1 inline h-4 w-4" />Vista de impresión</button>}</article>)}</div>}
    {formKind && <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-slate-950/50 p-4">
      <form role="dialog" aria-modal="true" aria-labelledby={modalTitleId} onSubmit={(event) => void saveForm(event)} onKeyDown={event => { if (event.key === 'Escape' && !saving) setFormKind(null); }} className="my-auto w-full max-w-2xl rounded-2xl bg-white p-5 shadow-xl">
        <div className="mb-4 flex items-start justify-between gap-4">
          <div><h2 id={modalTitleId} className="text-lg font-semibold">{formKind === 'report' && editingReport ? 'Editar informe' : titles[formKind]}</h2>{formPatient && <p className="text-sm text-slate-600">Paciente: {formPatient.name}</p>}</div>
          <button type="button" disabled={saving} onClick={() => setFormKind(null)} aria-label="Cerrar"><X className="h-5 w-5" /></button>
        </div>
        {formError && <p role="alert" className="mb-4 rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{formError}</p>}
        {formKind === 'prescription' && <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-slate-800">
          <p><strong>Alergias registradas:</strong> {record?.patient.allergies || 'Sin información registrada. Verifica antes de prescribir.'}</p>
          <p className="mt-1">El catálogo ayuda a identificar el medicamento y su presentación. El profesional revisa y define la dosis, frecuencia, duración e indicaciones.</p>
          <p className="mt-2"><a href="https://www.vademecum.es/ve/medicamentos" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
            className="font-semibold text-teal-900 underline underline-offset-2">Consultar Vademecum Venezuela</a> <span className="text-xs text-slate-600">(sitio externo, sin enviar el nombre del paciente ni lo que escribiste en el récipe)</span></p>
        </div>}
        {isDoctor && isClinicalIssuance(formKind) && !professional && <div className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          Completa tu nombre y título profesional antes de emitir. <button type="button" className="font-semibold underline" onClick={() => window.dispatchEvent(new Event('nexoss:open-professional-profile'))}>Abrir perfil profesional</button>
        </div>}
        {formKind === 'report' && <p className="mb-4 rounded-lg bg-teal-50 p-3 text-sm text-teal-900">Escribe solo lo que se entregará al paciente. Las notas internas no se copian al informe.{editingReport && ' Al guardar se conserva la versión anterior; los PDF ya descargados no cambian.'}</p>}
        {formKind === 'appointment' && activeDentalServices.length > 0 && <label className="mb-4 block text-sm">
          <span className="mb-1 block text-slate-700">Usar servicio dental como motivo</span>
          <select value="" className={fieldClass} onChange={event => {
            const service = activeDentalServices.find(item => item.id === event.target.value);
            if (service) setForm(current => ({ ...current, reason: service.name,
              ...(service.durationMinutes === null ? {} : { durationMinutes: String(service.durationMinutes) }),
            }));
          }}>
            <option value="">Seleccionar servicio (opcional)</option>
            {activeDentalServices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
        <div className="space-y-4">
          {guidedHistoryForm && <p className="text-sm text-slate-600">Marca los antecedentes y hábitos que hayas evaluado. Lo que no se seleccione queda sin evaluar.</p>}
          {formGroups(formKind).map(({ label, fields }, index) => <fieldset key={label || index} className="grid min-w-0 gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-2">
            {label && <legend className="px-1 text-sm font-semibold text-slate-700">{label}</legend>}
            {fields.map((field, fieldIndex) => <div key={field.key} className={field.wide ? 'sm:col-span-2' : ''}>
              {guidedHistoryForm && field.key === 'chronicConditions' ? <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
                <legend className="px-1 text-sm font-medium">Antecedentes personales</legend>
                <div className="flex flex-wrap gap-2">
                  {personalHistoryChoices.map(choice => <label key={choice} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm">
                    <input type="checkbox" checked={selectedConditions.selected.includes(choice)} onChange={event => {
                      const next = event.target.checked ? [...selectedConditions.selected, choice] : selectedConditions.selected.filter(item => item !== choice);
                      setField(field.key, writeGuidedConditions(next, selectedConditions.notes));
                    }} />{choice}
                  </label>)}
                </div>
                <label htmlFor={modalTitleId + '-guided-conditions'} className="block text-sm">Otras condiciones u observaciones</label>
                <textarea id={modalTitleId + '-guided-conditions'} rows={2} className={fieldClass} value={selectedConditions.notes}
                  onChange={event => setField(field.key, writeGuidedConditions(selectedConditions.selected, event.target.value))} />
              </fieldset> : guidedHistoryForm && field.key === 'smokingHabits' ? <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3">
                <legend className="px-1 text-sm font-medium">Hábitos</legend>
                <div className="grid gap-3 sm:grid-cols-2">{clinicalHabitNames.map(habit => <label key={habit} className="block text-sm">{habit}
                  <select className={fieldClass} value={selectedHabits.statuses[habit] ?? ''} onChange={event =>
                    setField(field.key, writeGuidedHabits({ ...selectedHabits.statuses, [habit]: event.target.value }, selectedHabits.notes))}>
                    <option value="">Sin evaluar</option>
                    {clinicalHabitStatusChoices.map(status => <option key={status} value={status}>{status}</option>)}
                  </select>
                </label>)}</div>
                <label htmlFor={modalTitleId + '-guided-habits'} className="block text-sm">Observaciones sobre hábitos</label>
                <textarea id={modalTitleId + '-guided-habits'} rows={2} className={fieldClass} value={selectedHabits.notes}
                  onChange={event => setField(field.key, writeGuidedHabits(selectedHabits.statuses, event.target.value))} />
              </fieldset> : <>
              <label htmlFor={modalTitleId + '-' + field.key} className="mb-1 block text-sm text-slate-700">{guidedMedicalHistory && formKind === 'consultation' && field.key === 'symptoms' ? 'Enfermedad actual' : guidedHistoryForm && field.key === 'personalHistory' ? 'Otros antecedentes personales' : field.label}</label>
              {field.key === 'bloodType' ? <PatientBloodTypeSelect id={modalTitleId + '-bloodType'} value={form.bloodType || ''} onChange={value=>setField('bloodType',value)} className={fieldClass} /> : field.wide ? <textarea id={modalTitleId + '-' + field.key} ref={field.key === 'instructions' ? indicationInput : formKind === 'report' && field.key === 'content' ? reportEditor : undefined} required={field.required && !(formKind === 'report' && field.key === 'content')} rows={field.key === 'content' ? 8 : 3} value={form[field.key] ?? ''} onChange={event => setField(field.key, event.target.value)} className={fieldClass} />
                : <input id={modalTitleId + '-' + field.key} autoFocus={index === 0 && fieldIndex === 0} required={field.required && !(field.key === 'providerName' && isDoctor && isClinicalIssuance(formKind))} readOnly={field.key === 'providerName' && isDoctor && isClinicalIssuance(formKind)} type={field.type || 'text'} value={field.key === 'providerName' && isDoctor && isClinicalIssuance(formKind) ? professional?.fullName || '' : form[field.key] ?? ''} onChange={event => setField(field.key, event.target.value)} className={fieldClass} />}
              </>}
              {dentalCatalog && isDoctor && formPatient?.id === selectedId && field.wide && availableDictationCharacters(field.key, form[field.key]) > 0 && (formKind === 'clinicalHistory' || formKind === 'consultation') &&
                <div className="mt-2">
                  <button type="button" aria-expanded={dictationField === field.key} className="rounded-lg border border-teal-700 px-3 py-1.5 text-xs font-semibold text-teal-900" onClick={() => setDictationField(current => current === field.key ? null : field.key)}>Dictar: {field.label}</button>
                  {dictationField === field.key && <ClinicalDictation key={field.key} contextKey={(companyId || '') + ':' + formPatient.id + ':' + field.key} label={field.label} maxLength={availableDictationCharacters(field.key, form[field.key])} onApply={dictated => setForm(current => ({ ...current, [field.key]: [current[field.key], dictated].filter(Boolean).join('\n') }))} />}
                </div>}
              {formKind === 'report' && field.key === 'content' && <>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" onClick={() => setForm(current => ({...current, content:addClinicalReportOutline(current.content || '')}))} className="rounded-lg border border-teal-700 px-3 py-2 text-xs font-semibold text-teal-900">Insertar secciones del informe</button>
                  {(['Viñetas', 'Numeración'] as const).map((label, index) => <button type="button" key={label} className="rounded-lg border border-teal-700 px-3 py-2 text-xs font-semibold text-teal-900" onClick={() => {
                    const editor = reportEditor.current;
                    if (!editor) return;
                    const next = insertReportList(editor.value, editor.selectionStart, editor.selectionEnd, index === 1);
                    setField('content', next.text);
                    requestAnimationFrame(() => { editor.focus(); editor.setSelectionRange(next.cursor, next.cursor); });
                  }}>{label}</button>)}
                </div>
                <fieldset className="mt-3 grid gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-2">
                  <legend className="px-1 text-sm font-semibold">Examen físico: mediciones</legend>
                  <p className="text-xs text-slate-600 sm:col-span-2">Registra solo los valores que mediste. Al guardar se incorporan a Examen físico. Para quitar una medida anterior, borra su línea en el texto.</p>
                  {examMeasureFields.map(({ key, label, unit, hint }) => <label key={key} className="text-sm">
                    {label} ({unit})<input type="text" inputMode={key === 'pani' ? 'text' : 'decimal'} maxLength={16} placeholder={hint} value={examMeasures[key] || ''}
                      className={fieldClass} onChange={event => setExamMeasures(current => ({...current,[key]:event.target.value}))} />
                  </label>)}
                </fieldset>
              </>}
              {formKind==='prescription'&&field.key==='medicationName'&&companyId&&formPatient?.id===selectedId&&
                <MedicationCatalogSuggestions key={companyId+':'+formPatient.id} companyId={companyId} query={form.medicationName||''}
                  canEdit={isDoctor&&Boolean(professional)} onSelect={label=>setField('medicationName',label)} />}
              {formKind==='prescription'&&(field.key==='dosage'||field.key==='frequency')&&<label className="mt-2 block text-xs">
                Formato de {field.key==='dosage'?'dosis':'frecuencia'}
                <select value="" disabled={Boolean(form[field.key]?.trim())} className={fieldClass} onChange={event=>{
                  if(event.target.value){setField(field.key,event.target.value);const input=document.getElementById(modalTitleId+'-'+field.key) as HTMLInputElement|null;
                    requestAnimationFrame(()=>{input?.focus();const offset=input?.value.indexOf('___')??-1;if(offset>=0)input?.setSelectionRange(offset,offset+3);});}
                }}>
                 <option value="">Elegir formato (opcional)</option>
                 {(field.key==='dosage'?prescriptionDoseFormats:prescriptionFrequencyFormats).map(option=><option key={option} value={option}>{option}</option>)}
                </select>
              </label>}
              {field.key === 'medicationName' && medicationOptions.length === 0 && <p className="mt-2 text-xs text-slate-600">Sin récipe previo para este paciente. Escribe el medicamento elegido por el profesional.</p>}
              {field.key === 'medicationName' && medicationOptions.length > 0 && <label className="mt-2 block text-sm">
                <span className="mb-1 block text-slate-600">Nombres ya registrados para este paciente</span>
                <select value="" onChange={event => { if (event.target.value) setField('medicationName', event.target.value); }} className={fieldClass}>
                  <option value="">Elegir uno o escribir otro nombre arriba</option>
                  {medicationOptions.map(name => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>}
              {field.key === 'instructions' && (formKind === 'prescription' || formKind === 'examOrder') && <div className="mt-2">
                <p className="text-xs text-slate-600">Añade un apartado y escribe la indicación correspondiente:</p>
                <div className="mt-2 flex flex-wrap gap-2">{draftIndicationOptions.map(label => <button type="button" key={label}
                  onClick={() => { setForm(current => ({ ...current, instructions: addIndicationSection(current.instructions || '', label) })); indicationInput.current?.focus(); }}
                  className="rounded-full border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-medium text-teal-900">{label}</button>)}</div>
              </div>}
            </div>)}
          </fieldset>)}
        </div>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" disabled={saving} onClick={() => setFormKind(null)} className="rounded-lg border border-slate-300 px-4 py-2">Cancelar</button>
          <button disabled={saving || (isDoctor && isClinicalIssuance(formKind) && !professional)} className="rounded-lg bg-[#102b4c] px-4 py-2 font-semibold text-white disabled:opacity-50">{saving ? 'Guardando…' : formKind === 'report' && editingReport ? 'Guardar cambios' : 'Guardar'}</button>
        </div>
      </form>
    </div>}
  </div></div>;
};

function RecordSection({ title, records, empty, onAdd }: { title: string; records: any[]; empty: string; onAdd: () => void }) {
  return <section className="rounded-xl border border-slate-200 bg-white p-5"><div className="flex items-center justify-between"><h2 className="font-semibold">{title}</h2><button onClick={onAdd} className="rounded-lg bg-[#102b4c] px-3 py-2 text-sm font-semibold text-white"><Plus className="mr-1 inline h-4 w-4" />Nuevo</button></div>{records.length ? records.map((item) => <p key={item.id} className="mt-3 rounded-lg bg-slate-50 p-3 text-sm">{item.concept || item.starts_at || 'Registro'} {item.amount ? `· ${item.amount} ${item.currency}` : ''}</p>) : <p className="mt-3 text-sm text-slate-500">{empty}</p>}</section>;
}

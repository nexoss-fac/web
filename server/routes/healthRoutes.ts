import { dispatchDentalPlan, readDentalPlan, saveDentalPlan } from './dentalPlanStore.ts';
import { normalizeDentalPlan, planRevision } from '../../src/domain/dentalPlan.ts';
import { registerClinicBillingRoutes } from './clinicBillingRoutes.ts';
import { appendDentalEvaluation, readDentalEvaluation } from './dentalEvaluationStore.ts';
import { normalizeDentalEvaluation } from '../../src/domain/dentalEvaluation.ts';
import { parseReportRevision, reviseClinicalReport } from './clinicalReportRevision.ts';
import { addClinicalMedication, archiveClinicalMedication, readClinicalMedicationCatalog } from './clinicalMedicationCatalog.ts';
import { hasUnfilledPrescriptionSlots } from '../../src/domain/clinicalMedicationCatalog.ts';
import { STARTER_DENTAL_SERVICES, isDentalWorkspace, normalizeDentalCatalog } from '../../src/domain/dentalCatalog.ts';
import type { Express, Request, RequestHandler, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { getNeonSql, initDatabaseSchema } from '../db.ts';
import type { TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';
import { updatePatientClinicalHistory, validateClinicalHistoryPatch } from './clinicalHistoryPatch.ts';
import { readProfessionalProfile, resolveClinicalIssuer, saveProfessionalProfile, validateProfessionalProfile } from './professionalProfile.ts';

type Sql = NonNullable<ReturnType<typeof getNeonSql>>;
const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function authorizedClinic(req: Request, res: Response): boolean {
  const tenant = (req as TenantAuthenticatedRequest).tenant;
  if (!tenant || tenant.industryTemplate !== 'health') {
    res.status(403).json({ error: 'El expediente clínico solo está disponible para empresas del rubro Salud.' });
    return false;
  }
  return true;
}

function identity(req: Request) {
  return (req as TenantAuthenticatedRequest).tenant?.uid || 'system';
}

/** Only called after tenant and role checks in the route wrapper. */
function clinicalTenant(req: Request) {
  return (req as TenantAuthenticatedRequest).tenant!;
}

async function clinicalIssuer(req: Request, res: Response, sql: Sql) {
  const tenant = clinicalTenant(req);
  const issuer = await resolveClinicalIssuer(sql, tenant, text(req.body?.providerName, 180));
  if (!issuer) {
    if (tenant.role === 'doctor') {
      res.status(409).json({ code: 'PROFESSIONAL_PROFILE_REQUIRED', error: 'Completa tu perfil profesional (título, especialidad, MPPS y CMEB) para emitir este documento.' });
    } else {
      res.status(400).json({ error: 'Indica el profesional responsable del documento.' });
    }
  }
  return issuer;
}

export function registerHealthRoutes(app: Express, ownerOnly: RequestHandler): void {
  registerClinicBillingRoutes(app, {getNeonSql, initDatabaseSchema});
  const clinicStaffOnly: RequestHandler = (req, res, next) => {
    const role = (req as TenantAuthenticatedRequest).tenant?.role;
    if (!['owner', 'admin', 'doctor'].includes(String(role))) return res.status(403).json({ error: 'Tu rol no permite acceder al expediente clínico.' });
    next();
  };
  const route = (handler: (req: Request, res: Response, sql: Sql) => Promise<unknown>, allowedRoles: string[] = ['owner', 'admin', 'doctor']) => [clinicStaffOnly, async (req: Request, res: Response) => {
    const role = (req as TenantAuthenticatedRequest).tenant?.role;
    if (!allowedRoles.includes(String(role))) return res.status(403).json({ error: 'Tu rol no permite esta operación clínica.' });
    if (!authorizedClinic(req, res)) return;
    const sql = getNeonSql();
    if (!sql) return res.status(503).json({ error: 'La base de datos clínica no está disponible.' });
    try { await initDatabaseSchema(); await handler(req, res, sql); }
    catch { return res.status(503).json({ error: 'No se pudo procesar la información clínica.' }); }
  }] as const;

  const dentalEvaluationRoute = '/api/health/patients/:patientId/dental-evaluation';
  const evaluationNumber = (input: unknown) => typeof input==='string' && /^[1-9][0-9]{0,8}$/.test(input) ? Number(input) : null;
  app.get(dentalEvaluationRoute,...route(async(req,res,sql)=>{
    res.set('Cache-Control','private, no-store');
    const t=clinicalTenant(req);
    if(!isDentalWorkspace(t.industryTemplate,t.healthSpecialty))return res.status(403).json({error:'Evaluación odontológica no disponible para esta empresa.'});
    const {patientId}=req.params, revision=evaluationNumber(req.query.revision), before=evaluationNumber(req.query.before);
    if(!/^[a-zA-Z0-9_-]{1,64}$/.test(patientId)||(req.query.revision!==undefined&&revision===null)||(req.query.before!==undefined&&before===null))
      return res.status(400).json({error:'Revisa el expediente o la versión solicitada.'});
    const data=await readDentalEvaluation(sql,t.companyId,patientId,revision,before);
    return data ? res.json(data) : res.status(404).json({error:'Expediente o versión no encontrada.'});
  }));
  app.post(dentalEvaluationRoute,...route(async(req,res,sql)=>{
    res.set('Cache-Control','private, no-store');
    const t=clinicalTenant(req);
    if(!isDentalWorkspace(t.industryTemplate,t.healthSpecialty))return res.status(403).json({error:'Evaluación odontológica no disponible para esta empresa.'});
    const {patientId}=req.params, revision=req.body?.revision, fields=normalizeDentalEvaluation(req.body?.fields);
    if(!/^[a-zA-Z0-9_-]{1,64}$/.test(patientId)||!Number.isInteger(revision)||revision<0||revision>=999999999||!fields)
      return res.status(400).json({error:'Completa al menos un apartado de la evaluación.'});
    const profile=await readProfessionalProfile(sql,t);
    const author=validateProfessionalProfile(profile);
    if(!author.ok)return res.status(409).json({error:'Completa el perfil profesional antes de guardar.'});
    const record=await appendDentalEvaluation(sql,t.companyId,patientId,revision,fields,t.uid,author.profile.fullName);
    return record ? res.status(201).json({record}) : res.status(409).json({error:'La evaluación cambió o el expediente no está disponible. No se sobrescribió ningún dato.'});
  },['doctor']));

  const planRoute='/api/health/patients/:patientId/dental-plan';
  const planAccess=(req:Request,res:Response)=>{
    res.set('Cache-Control','private, no-store');
    const t=clinicalTenant(req);
    if(!isDentalWorkspace(t.industryTemplate,t.healthSpecialty)){
      res.status(403).json({error:'El plan por etapas solo está disponible en Odontología.'});return null;
    }
    if(!/^[a-zA-Z0-9_-]{1,64}$/.test(req.params.patientId)){
      res.status(400).json({error:'Expediente no válido.'});return null;
    }
    return t;
  };
  app.get(planRoute,...route(async(req,res,sql)=>{
    const t=planAccess(req,res);if(!t)return;
    const revision=evaluationNumber(req.query.revision),before=evaluationNumber(req.query.before);
    if((req.query.revision!==undefined&&revision===null)||(req.query.before!==undefined&&before===null))
      return res.status(400).json({error:'Versión no válida.'});
    const data=await readDentalPlan(sql,t.companyId,req.params.patientId,revision,before);
    return data?res.json(data):res.status(404).json({error:'Expediente o versión no encontrada.'});
  }));
  app.post(planRoute,...route(async(req,res,sql)=>{
    const t=planAccess(req,res);if(!t)return;
    const revision=req.body?.revision,plan=normalizeDentalPlan(req.body?.plan);
    if(!planRevision(revision)||!plan)return res.status(400).json({error:'Revisa las etapas, los tratamientos, las fechas y los montos.'});
    const author=validateProfessionalProfile(await readProfessionalProfile(sql,t));
    if(!author.ok)return res.status(409).json({error:'Completa tu perfil profesional antes de guardar.'});
    const {fullName,professionalTitle,specialty,mpps,cmeb}=author.profile;
    const record=await saveDentalPlan(sql,t.companyId,req.params.patientId,revision,plan,t.uid,{fullName,professionalTitle,specialty,mpps,cmeb});
    return record?res.status(201).json({record}):res.status(409).json({error:'El plan cambió o se intentó modificar un precio o un concepto ya enviado. No se sobrescribió nada.'});
  },['doctor']));
  app.post(planRoute+'/dispatch',...route(async(req,res,sql)=>{
    const t=planAccess(req,res);if(!t)return;
    const revision=req.body?.revision;
    if(!planRevision(revision)||revision===0)return res.status(400).json({error:'Guarda primero una versión del plan.'});
    if(!validateProfessionalProfile(await readProfessionalProfile(sql,t)).ok)
      return res.status(409).json({error:'Completa tu perfil profesional antes de enviar.'});
    const chargeId=await dispatchDentalPlan(sql,t.companyId,req.params.patientId,revision,req.body?.ids,t.uid);
    return chargeId?res.status(201).json({chargeId}):res.status(409).json({error:'No se envió. Verifica la versión, la vigencia, que las etapas seleccionadas estén aceptadas, tengan precio y no se hayan enviado antes.'});
  },['doctor']));

  app.get('/api/health/medication-catalog', ...route(async (req,res,sql) => {
    res.set('Cache-Control','private, no-store');
    return res.json({items:await readClinicalMedicationCatalog(sql,clinicalTenant(req).companyId)});
  }));
  app.post('/api/health/medication-catalog', ...route(async (req,res,sql) => {
    res.set('Cache-Control','private, no-store');
    const tenant=clinicalTenant(req);
    if(!validateProfessionalProfile(await readProfessionalProfile(sql,tenant)).ok)
      return res.status(409).json({error:'Completa tu perfil profesional antes de editar el catálogo.'});
    const result=await addClinicalMedication(sql,tenant,req.body);
    return res.status(result.status).json(result.status===201?{item:result.item}:{error:result.error});
  },['doctor']));
  app.patch('/api/health/medication-catalog/:id/archive', ...route(async(req,res,sql)=>{
    res.set('Cache-Control','private, no-store');
    const tenant=clinicalTenant(req);
    if(!validateProfessionalProfile(await readProfessionalProfile(sql,tenant)).ok)
      return res.status(409).json({error:'Completa tu perfil profesional antes de editar el catálogo.'});
    if(!await archiveClinicalMedication(sql,tenant,req.params.id)) return res.status(404).json({error:'Entrada activa no encontrada.'});
    return res.json({archived:true});
  },['doctor']));

  app.get('/api/health/dental-catalog', ...route(async (req, res, sql) => {
    res.set('Cache-Control', 'no-store');
    const tenant = clinicalTenant(req);
    if (!isDentalWorkspace(tenant.industryTemplate, tenant.healthSpecialty)) return res.json({ enabled: false });
    const rows = await sql`SELECT services, revision FROM health_dental_catalog WHERE company_id = ${tenant.companyId}`;
    return res.json({ enabled: true, services: rows[0]?.services ?? STARTER_DENTAL_SERVICES, revision: rows[0]?.revision ?? 0 });
  }));

  app.put('/api/health/dental-catalog', ...route(async (req, res, sql) => {
    res.set('Cache-Control', 'no-store');
    const tenant = clinicalTenant(req);
    if (!isDentalWorkspace(tenant.industryTemplate, tenant.healthSpecialty)) return res.status(403).json({ error: 'El perfil Odontología no está habilitado.' });
    const services = normalizeDentalCatalog(req.body?.services);
    const revision = req.body?.revision;
    if (!services || !Number.isInteger(revision) || revision < 0 || revision >= 2147483647) {
      return res.status(400).json({ error: 'Revisa los nombres, las duraciones y los servicios duplicados.' });
    }
    const serialized = JSON.stringify(services);
    const rows = revision === 0
      ? await sql`INSERT INTO health_dental_catalog (company_id, services, revision)
          VALUES (${tenant.companyId}, ${serialized}::jsonb, 1) ON CONFLICT (company_id) DO NOTHING RETURNING revision`
      : await sql`UPDATE health_dental_catalog SET services = ${serialized}::jsonb, revision = revision + 1
          WHERE company_id = ${tenant.companyId} AND revision = ${revision} RETURNING revision`;
    if (!rows[0]) return res.status(409).json({ error: 'Otra persona cambió el catálogo. Recarga la página antes de volver a editarlo.' });
    return res.json({ enabled: true, services, revision: rows[0].revision });
  }, ['owner', 'admin']));

  app.get('/api/health/professional-profile', ...route(async (req, res, sql) => {
    res.set('Cache-Control', 'no-store');
    const profile = await readProfessionalProfile(sql, clinicalTenant(req));
    return res.json({ profile, complete: validateProfessionalProfile(profile).ok });
  }, ['doctor']));

  app.put('/api/health/professional-profile', ...route(async (req, res, sql) => {
    res.set('Cache-Control', 'no-store');
    const validated = validateProfessionalProfile(req.body);
    if (validated.ok === false) return res.status(400).json({ error: validated.error });
    const profile = await saveProfessionalProfile(sql, clinicalTenant(req), validated.profile);
    return res.json({ profile, complete: true });
  }, ['doctor']));

  app.get('/api/health/patients', ...route(async (_req, res, sql) => {
    const patients = await sql`SELECT id, patient_number, first_name, last_name, national_id, occupation, gender, birth_date, phone, email, created_at FROM health_patients ORDER BY last_name, first_name LIMIT 500`;
    return res.json({ patients });
  }));

  app.post('/api/health/patients', ...route(async (req, res, sql) => {
    const firstName = text(req.body?.firstName, 120); const lastName = text(req.body?.lastName, 120);
    if (!firstName || !lastName) return res.status(400).json({ error: 'Nombre y apellido del paciente son obligatorios.' });
    const id = randomUUID();
    const company = clinicalTenant(req).companyId;
    // Keep any legacy numeric histories (including unprefixed imports), but do not
    // treat the former exactly eight-character UUID prefix as a legacy sequence.
    const result = await sql`WITH established AS (
      SELECT coalesce(max(substring(patient_number from '^(?:HC-)?([0-9]{1,7})$')::integer),0) AS last_number FROM health_patients
    ), reserved AS (
      INSERT INTO health_patient_number_counters (company_id,last_number) SELECT ${company}, established.last_number+1 FROM established
      ON CONFLICT (company_id) DO UPDATE
        SET last_number=greatest(health_patient_number_counters.last_number+1, EXCLUDED.last_number)
      RETURNING last_number
    )

    INSERT INTO health_patients (id, patient_number, first_name, last_name, birth_date, phone, email, address, emergency_contact_name, emergency_contact_phone, general_clinical_info, allergies, national_id, occupation, gender, blood_type, personal_history, chronic_conditions, surgical_history, smoking_habits, current_medications, family_history, created_by)
      SELECT ${id}, 'HC-'||lpad(last_number::text,greatest(5,length(last_number::text)),'0'), ${firstName}, ${lastName}, ${text(req.body?.birthDate, 10) || null}::date, ${text(req.body?.phone, 40)}, ${text(req.body?.email, 180)}, ${text(req.body?.address, 1000)}, ${text(req.body?.emergencyContactName, 180)}, ${text(req.body?.emergencyContactPhone, 40)}, ${text(req.body?.generalClinicalInfo, 4000)}, ${text(req.body?.allergies, 2000)}, ${text(req.body?.nationalId, 40)}, ${text(req.body?.occupation, 180)}, ${text(req.body?.gender, 40)}, ${text(req.body?.bloodType, 12)}, ${text(req.body?.personalHistory, 4000)}, ${text(req.body?.chronicConditions, 4000)}, ${text(req.body?.surgicalHistory, 4000)}, ${text(req.body?.smokingHabits, 1000)}, ${text(req.body?.currentMedications, 4000)}, ${text(req.body?.familyHistory, 4000)}, ${identity(req)} FROM reserved RETURNING id, patient_number, first_name, last_name, national_id, birth_date, phone, email`;
    return res.status(201).json({ patient: result[0] });
  }));


  app.get('/api/health/providers', ...route(async (_req, res, sql) => {
    const providers = await sql`SELECT id, full_name, role, specialty, license_number, active, created_at FROM health_providers ORDER BY full_name LIMIT 300`;
    return res.json({ providers });
  }));

  app.post('/api/health/providers', ...route(async (req, res, sql) => {
    const fullName = text(req.body?.fullName, 180);
    const role = ['doctor','aesthetician','nurse','staff'].includes(req.body?.role) ? req.body.role : 'staff';
    if (!fullName) return res.status(400).json({ error: 'El nombre del profesional es obligatorio.' });
    const id = randomUUID();
    const rows = await sql`INSERT INTO health_providers (id, full_name, role, specialty, license_number, created_by)
      VALUES (${id}, ${fullName}, ${role}, ${text(req.body?.specialty,180)}, ${text(req.body?.licenseNumber,80)}, ${identity(req)}) RETURNING *`;
    return res.status(201).json({ provider: rows[0] });
  }, ['owner', 'admin']));

  app.get('/api/health/appointment-requests', ...route(async (_req, res, sql) => {
    const requests = await sql`SELECT * FROM health_appointment_requests ORDER BY created_at DESC LIMIT 500`;
    return res.json({ requests });
  }));

  app.post('/api/health/appointment-requests', ...route(async (req, res, sql) => {
    const patientName = text(req.body?.patientName,180), phone = text(req.body?.phone,40);
    if (!patientName || !phone) return res.status(400).json({ error: 'Nombre y teléfono son obligatorios.' });
    const id = randomUUID(), preferred = text(req.body?.preferredAt,40);
    const rows = await sql`INSERT INTO health_appointment_requests (id,patient_name,phone,email,reason,preferred_at,source,created_by)
      VALUES (${id},${patientName},${phone},${text(req.body?.email,180)},${text(req.body?.reason,2000)},${Number.isFinite(Date.parse(preferred)) ? preferred : null},${text(req.body?.source,80)},${identity(req)}) RETURNING *`;
    return res.status(201).json({ request: rows[0] });
  }));

  app.patch('/api/health/appointment-requests/:requestId', ...route(async (req, res, sql) => {
    const status = ['new','contacted','scheduled','discarded'].includes(req.body?.status) ? req.body.status : null;
    if (!status) return res.status(400).json({ error: 'Estado de solicitud no válido.' });
    const rows = await sql`UPDATE health_appointment_requests SET status=${status}, notes=COALESCE(${text(req.body?.notes,2000) || null},notes) WHERE id=${text(req.params.requestId,64)} RETURNING *`;
    if (!rows[0]) return res.status(404).json({ error: 'No se encontró la solicitud.' });
    return res.json({ request: rows[0] });
  }));

  app.get('/api/health/blog', ...route(async (req, res, sql) => {
    const publishedOnly = req.query.published === 'true';
    const posts = publishedOnly
      ? await sql`SELECT id,title,slug,summary,cover_image,images,video_url,published,published_at,created_at,updated_at FROM health_blog_posts WHERE published=TRUE ORDER BY published_at DESC LIMIT 200`
      : await sql`SELECT * FROM health_blog_posts ORDER BY updated_at DESC LIMIT 200`;
    return res.json({ posts });
  }));

  app.post('/api/health/blog', ...route(async (req, res, sql) => {
    const title=text(req.body?.title,240), content=text(req.body?.content,30000);
    const slug=text(req.body?.slug,260).toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-|-$/g,'');
    if (!title || !content || !slug) return res.status(400).json({ error: 'Título, slug y contenido son obligatorios.' });
    const id=randomUUID();
    try {
      const rows=await sql`INSERT INTO health_blog_posts (id,author_id,title,slug,summary,content,cover_image,images,video_url,published,published_at,created_by)
        VALUES (${id},${identity(req)},${title},${slug},${text(req.body?.summary,3000)},${content},${text(req.body?.coverImage,2000)},${JSON.stringify(Array.isArray(req.body?.images)?req.body.images.slice(0,30):[])},${text(req.body?.videoUrl,1000)},${!!req.body?.published},CASE WHEN ${!!req.body?.published} THEN NOW() ELSE NULL END,${identity(req)}) RETURNING *`;
      return res.status(201).json({ post: rows[0] });
    } catch { return res.status(409).json({ error: 'Ya existe una publicación con ese slug.' }); }
  }, ['owner', 'admin']));

  app.post('/api/health/patients/:patientId/aesthetic-histories', ...route(async (req, res, sql) => {
    const patientId=text(req.params.patientId,64), treatment=text(req.body?.treatmentType,180);
    if (!treatment) return res.status(400).json({ error: 'El tipo de tratamiento es obligatorio.' });
    const id=randomUUID();
    const rows=await sql`INSERT INTO health_aesthetic_histories (id,patient_id,provider_id,treatment_type,other_treatment,skin_type,product_allergies,contraindications,previous_treatments,treated_area,products_used,technique,observations,aftercare_recommendations,created_by)
      VALUES (${id},${patientId},${text(req.body?.providerId,64)||null},${treatment},${text(req.body?.otherTreatment,2000)},${text(req.body?.skinType,100)},${text(req.body?.productAllergies,2000)},${text(req.body?.contraindications,3000)},${text(req.body?.previousTreatments,3000)},${text(req.body?.treatedArea,1000)},${text(req.body?.productsUsed,3000)},${text(req.body?.technique,3000)},${text(req.body?.observations,4000)},${text(req.body?.aftercareRecommendations,4000)},${identity(req)}) RETURNING *`;
    return res.status(201).json({ aestheticHistory: rows[0] });
  }));

  app.post('/api/health/payments/:paymentId/installments', ...route(async (req, res, sql) => {
    const paymentId=text(req.params.paymentId,64), amount=Number(req.body?.amount);
    if (!Number.isFinite(amount) || amount<=0) return res.status(400).json({ error: 'El monto del abono debe ser mayor que cero.' });
    const payment=await sql`SELECT id,amount,currency FROM health_payments WHERE id=${paymentId} LIMIT 1`;
    if (!payment[0]) return res.status(404).json({ error: 'No se encontró la factura o pago.' });
    const totals=await sql`SELECT COALESCE(SUM(amount),0) AS paid FROM health_payment_installments WHERE payment_id=${paymentId}`;
    const outstanding=Number(payment[0].amount)-Number(totals[0]?.paid||0);
    if (amount>outstanding+0.005) return res.status(400).json({ error: 'El abono supera el saldo pendiente.' });
    const id=randomUUID();
    const rows=await sql`INSERT INTO health_payment_installments (id,payment_id,amount,method,reference,notes,created_by)
      VALUES (${id},${paymentId},${amount},${text(req.body?.method,80)},${text(req.body?.reference,120)},${text(req.body?.notes,1000)},${identity(req)}) RETURNING *`;
    return res.status(201).json({ installment: rows[0], balance: Math.max(0,outstanding-amount) });
  }, ['owner', 'admin']));

  app.get('/api/health/patients/:patientId/record', ...route(async (req, res, sql) => {
    const patientId = text(req.params.patientId, 64);
    const found = await sql`SELECT * FROM health_patients WHERE id = ${patientId} LIMIT 1`;
    if (!found[0]) return res.status(404).json({ error: 'No se encontró el paciente.' });
    const [appointments, consultations, prescriptions, examOrders, reports, payments, aestheticHistories] = await Promise.all([
      sql`SELECT * FROM health_appointments WHERE patient_id = ${patientId} ORDER BY starts_at DESC LIMIT 200`,
      sql`SELECT * FROM health_consultations WHERE patient_id = ${patientId} ORDER BY consulted_at DESC LIMIT 200`,
      sql`SELECT * FROM health_prescriptions WHERE patient_id = ${patientId} ORDER BY issued_at DESC LIMIT 200`,
      sql`SELECT * FROM health_exam_orders WHERE patient_id = ${patientId} ORDER BY ordered_at DESC LIMIT 200`,
      sql`SELECT * FROM health_patient_reports WHERE patient_id = ${patientId} ORDER BY issued_at DESC LIMIT 200`,
      ['owner', 'admin', 'accountant'].includes(String((req as TenantAuthenticatedRequest).tenant?.role))
        ? sql`SELECT * FROM health_payments WHERE patient_id = ${patientId} ORDER BY created_at DESC LIMIT 200`
        : Promise.resolve([]),
      sql`SELECT * FROM health_aesthetic_histories WHERE patient_id = ${patientId} ORDER BY performed_at DESC LIMIT 200`,
    ]);
    return res.json({ patient: found[0], appointments, consultations, prescriptions, examOrders, reports: reports.map(({ created_by, ...report }) => ({
      ...report, can_edit: clinicalTenant(req).role === 'doctor' && created_by === clinicalTenant(req).uid,
    })), payments, aestheticHistories });
  }));

  app.patch('/api/health/patients/:patientId/clinical-history', ...route(async (req, res, sql) => {
    res.set('Cache-Control', 'no-store');
    const patientId = req.params.patientId;
    if (typeof patientId !== 'string' || !patientId.trim() || patientId.length > 64 || patientId.includes('\0')) {
      return res.status(400).json({ error: 'Indica un paciente válido.' });
    }
    const patch = validateClinicalHistoryPatch(req.body);
    if (patch.valid === false) return res.status(400).json({ error: patch.error });
    const patient = await updatePatientClinicalHistory(sql, patientId, patch.values);
    if (!patient) return res.status(404).json({ error: 'No se encontró el paciente.' });
    return res.json({ patient });
  }));

  app.post('/api/health/patients/:patientId/appointments', ...route(async (req, res, sql) => {
    const patientId = text(req.params.patientId, 64); const provider = text(req.body?.providerName, 180); const startsAt = text(req.body?.startsAt, 40);
    if (!provider || !Number.isFinite(Date.parse(startsAt))) return res.status(400).json({ error: 'Indica profesional y fecha válida para la cita.' });
    const id = randomUUID();
    const rows = await sql`INSERT INTO health_appointments (id, patient_id, starts_at, duration_minutes, provider_name, reason, created_by) VALUES (${id}, ${patientId}, ${startsAt}, ${Number(req.body?.durationMinutes) || 30}, ${provider}, ${text(req.body?.reason, 1000)}, ${identity(req)}) RETURNING *`;
    return res.status(201).json({ appointment: rows[0] });
  }));

  app.post('/api/health/patients/:patientId/consultations', ...route(async (req, res, sql) => {
    const patientId = text(req.params.patientId, 64); const provider = text(req.body?.providerName, 180);
    if (!provider) return res.status(400).json({ error: 'Indica el profesional responsable de la consulta.' });
    const id = randomUUID();
    const rows = await sql`INSERT INTO health_consultations (id, patient_id, appointment_id, provider_name, reason, symptoms, findings, diagnosis, treatment_plan, internal_notes, created_by)
      VALUES (${id}, ${patientId}, ${text(req.body?.appointmentId, 64) || null}, ${provider}, ${text(req.body?.reason, 2000)}, ${text(req.body?.symptoms, 4000)}, ${text(req.body?.findings, 4000)}, ${text(req.body?.diagnosis, 4000)}, ${text(req.body?.treatmentPlan, 4000)}, ${text(req.body?.internalNotes, 6000)}, ${identity(req)}) RETURNING *`;
    return res.status(201).json({ consultation: rows[0] });
  }));

  app.post('/api/health/patients/:patientId/prescriptions', ...route(async (req, res, sql) => {
    const patientId = text(req.params.patientId, 64); const medication = text(req.body?.medicationName, 240);
    if (hasUnfilledPrescriptionSlots(req.body?.dosage,req.body?.frequency,req.body?.duration,req.body?.instructions))
      return res.status(400).json({error:'Completa o quita los espacios en blanco de las sugerencias antes de guardar el récipe.'});
    if (!medication) return res.status(400).json({ error: 'Indica el medicamento.' });
    const provider = await clinicalIssuer(req, res, sql);
    if (!provider) return;
    const id = randomUUID();
    const rows = await sql`INSERT INTO health_prescriptions (id, patient_id, consultation_id, provider_name, provider_title, provider_specialty, provider_mpps, provider_cmeb, medication_name, dosage, frequency, duration, instructions, created_by)
      VALUES (${id}, ${patientId}, ${text(req.body?.consultationId, 64) || null}, ${provider.name}, ${provider.professionalTitle}, ${provider.specialty}, ${provider.mpps}, ${provider.cmeb}, ${medication}, ${text(req.body?.dosage, 160)}, ${text(req.body?.frequency, 160)}, ${text(req.body?.duration, 120)}, ${text(req.body?.instructions, 3000)}, ${identity(req)}) RETURNING *`;
    return res.status(201).json({ prescription: rows[0] });
  }));

  app.post('/api/health/patients/:patientId/exam-orders', ...route(async (req, res, sql) => {
    const patientId = text(req.params.patientId, 64); const examName = text(req.body?.examName, 240);
    if (!examName) return res.status(400).json({ error: 'Indica el examen.' });
    const provider = await clinicalIssuer(req, res, sql);
    if (!provider) return;
    const id = randomUUID();
    const rows = await sql`INSERT INTO health_exam_orders (id, patient_id, consultation_id, provider_name, provider_title, provider_specialty, provider_mpps, provider_cmeb, exam_name, instructions, created_by)
      VALUES (${id}, ${patientId}, ${text(req.body?.consultationId, 64) || null}, ${provider.name}, ${provider.professionalTitle}, ${provider.specialty}, ${provider.mpps}, ${provider.cmeb}, ${examName}, ${text(req.body?.instructions, 3000)}, ${identity(req)}) RETURNING *`;
    return res.status(201).json({ examOrder: rows[0] });
  }));

  app.post('/api/health/patients/:patientId/reports', ...route(async (req, res, sql) => {
    const patientId = text(req.params.patientId, 64); const title = text(req.body?.title, 240); const content = text(req.body?.content, 12_000);
    if (!title || !content) return res.status(400).json({ error: 'Título y contenido del informe son obligatorios.' });
    const provider = await clinicalIssuer(req, res, sql);
    if (!provider) return;
    const id = randomUUID();
    const rows = await sql`INSERT INTO health_patient_reports (id, patient_id, consultation_id, title, patient_visible_content, provider_name, provider_title, provider_specialty, provider_mpps, provider_cmeb, created_by)
      VALUES (${id}, ${patientId}, ${text(req.body?.consultationId, 64) || null}, ${title}, ${content}, ${provider.name}, ${provider.professionalTitle}, ${provider.specialty}, ${provider.mpps}, ${provider.cmeb}, ${identity(req)}) RETURNING *`;
    return res.status(201).json({ report: rows[0] });
  }));

  app.patch('/api/health/patients/:patientId/reports/:reportId', ...route(async (req, res, sql) => {
    res.set('Cache-Control', 'private, no-store');
    const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
    const { patientId, reportId } = req.params;
    const change = parseReportRevision(req.body);
    if (!validId(patientId) || !validId(reportId) || !change)
      return res.status(400).json({ error: 'Revisa el título, el texto y la versión del informe.' });
    const tenant = clinicalTenant(req);
    if (!validateProfessionalProfile(await readProfessionalProfile(sql, tenant)).ok)
      return res.status(409).json({ error: 'Completa tu perfil profesional antes de corregir este informe.' });
    const saved = await reviseClinicalReport(sql, patientId, reportId, tenant.uid, change);
    if (!saved) return res.status(409).json({ error: 'El informe cambió o no está disponible para tu usuario. Cierra y vuelve a abrir el expediente para revisar la versión actual.' });
    return res.json({ revision: change.revision + 1 });
  }, ['doctor']));

  app.post('/api/health/patients/:patientId/payments', ...route(async (req, res, sql) => {
    const patientId = text(req.params.patientId, 64); const concept = text(req.body?.concept, 240); const amount = Number(req.body?.amount);
    if (!concept || !Number.isFinite(amount) || amount < 0) return res.status(400).json({ error: 'Indica concepto y monto válido.' });
    const id = randomUUID();
    const rows = await sql`INSERT INTO health_payments (id, patient_id, concept, amount, currency, method, status, paid_at, notes, created_by)
      VALUES (${id}, ${patientId}, ${concept}, ${amount}, ${req.body?.currency === 'VES' ? 'VES' : 'USD'}, ${text(req.body?.method, 80)}, ${req.body?.status === 'pending' ? 'pending' : 'paid'}, CASE WHEN ${req.body?.status === 'pending'} THEN NULL ELSE NOW() END, ${text(req.body?.notes, 1000)}, ${identity(req)}) RETURNING *`;
    return res.status(201).json({ payment: rows[0] });
  }, ['owner', 'admin']));


}

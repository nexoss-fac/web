import type { Express } from 'express';
import { clinicBirthdayMatch, type PatientBirthdaysToday } from '../../src/domain/patientBirthdays.ts';
import { getNeonSql, initDatabaseSchema } from '../db.ts';
import type { TenantAuthenticatedRequest } from '../multiempresa/companyAccess.ts';

type Dependencies = {
  getSql: typeof getNeonSql;
  initialize: typeof initDatabaseSchema;
  now: () => Date;
};

export function registerPatientBirthdayRoutes(app: Express, deps: Dependencies = {
  getSql: getNeonSql,
  initialize: initDatabaseSchema,
  now: () => new Date(),
}): void {
  // Register after authenticated company middleware. getSql resolves only the
  // active, authenticated tenant database; no client-supplied scope is used.
  app.get('/api/health/patient-birthdays/today', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const tenant = (req as TenantAuthenticatedRequest).tenant;
    if (!tenant?.companyId || tenant.industryTemplate !== 'health' || !['owner', 'admin', 'doctor'].includes(tenant.role)) {
      return res.status(403).json({ error: 'No tienes permiso para consultar este aviso clínico.' });
    }
    const sql = deps.getSql();
    if (!sql) return res.status(503).json({ error: 'El aviso de cumpleaños no está disponible.' });
    try {
      await deps.initialize();
      const { date, month, day, includeLeapDay } = clinicBirthdayMatch(deps.now());
      const rows = await sql`SELECT id, first_name, last_name FROM health_patients
        WHERE birth_date <= ${date}::date AND EXTRACT(MONTH FROM birth_date) = ${month}
          AND (EXTRACT(DAY FROM birth_date) = ${day} OR (${includeLeapDay}::boolean AND EXTRACT(DAY FROM birth_date) = 29))
        ORDER BY LOWER(last_name), LOWER(first_name), id`;
      const result: PatientBirthdaysToday = {
        date, patients: rows.map(({ id, first_name, last_name }) => ({ id, firstName: first_name, lastName: last_name })),
      };
      return res.json(result);
    } catch {
      return res.status(503).json({ error: 'No se pudieron consultar los cumpleaños de hoy.' });
    }
  });
}

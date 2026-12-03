export function parseReportRevision(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const row = body as Record<string, unknown>;
  const title = typeof row.title === 'string' ? row.title.trim() : '';
  const content = typeof row.content === 'string' ? row.content.trim() : '';
  const revision = row.revision;
  if (!title || !content || title.length > 240 || content.length > 12000
    || /\0/.test(title + content) || typeof revision !== 'number' || !Number.isInteger(revision)
    || revision < 1 || revision >= 2147483647) return null;
  return { title, content, revision };
}

export async function reviseClinicalReport(
  sql: (strings: TemplateStringsArray, ...values: (string | number)[]) => Promise<Record<string, unknown>[]>,
  patientId: string, reportId: string, authorId: string,
  edit: NonNullable<ReturnType<typeof parseReportRevision>>,
) {
  // The connection belongs to the active clinic. The author, patient and revision are checked
  // again inside the same operation that archives the previous text and updates the report.
  const rows = await sql`
    WITH previous AS MATERIALIZED (
      SELECT id, revision, title, patient_visible_content
      FROM health_patient_reports
      WHERE id = ${reportId} AND patient_id = ${patientId} AND created_by = ${authorId} AND revision = ${edit.revision}
      FOR UPDATE
    ), changed AS (
      UPDATE health_patient_reports AS report
      SET title = ${edit.title}, patient_visible_content = ${edit.content},
          revision = report.revision + 1, revised_at = NOW()
      FROM previous
      WHERE report.id = previous.id
      RETURNING previous.id, previous.revision, previous.title, previous.patient_visible_content
    )
    INSERT INTO health_patient_report_revisions (report_id, revision, title, patient_visible_content, replaced_by)
    SELECT id, revision, title, patient_visible_content, ${authorId} FROM changed
    RETURNING revision
  `;
  return rows.length === 1;
}

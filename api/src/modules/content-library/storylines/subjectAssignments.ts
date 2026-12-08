import type { StorylineQueryClient } from './repository.js';

export async function graphAssignmentsReady(db: StorylineQueryClient): Promise<boolean> {
  return (await db.query("SELECT to_regclass('content_storyline_subject_assignments') IS NOT NULL AS ready"))
    .rows[0].ready;
}

export async function readSubjectAssignments(db: StorylineQueryClient, ws: string, scope: string | null) {
  const result = new Map<string, string>();
  if (!(await graphAssignmentsReady(db))) return result;
  const { rows } = await db.query(
    `WITH RECURSIVE assigned(line_key,id) AS (
    SELECT line_key,subject_id FROM content_storyline_subject_assignments WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid
    UNION SELECT a.line_key,e.merged_into FROM assigned a JOIN kernel_registry_entries e ON e.workspace_id=$1 AND e.id=a.id
      WHERE e.state='merged'
  ) SELECT a.line_key,e.id FROM assigned a JOIN kernel_registry_entries e ON e.workspace_id=$1 AND e.id=a.id
      WHERE e.kind='entity' AND e.role='subject' AND e.state='confirmed'`,
    [ws, scope],
  );
  for (const r of rows) result.set(r.line_key, r.id);
  return result;
}

export async function assignGraphLineSubject(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  key: string,
  subject: string,
) {
  return (
    await db.query(
      `INSERT INTO content_storyline_subject_assignments(workspace_id,scope_id,line_key,subject_id)
    SELECT $1,$2,$3,id FROM kernel_registry_entries WHERE workspace_id=$1 AND id=$4
      AND kind='entity' AND role='subject' AND state='confirmed'
    ON CONFLICT(workspace_id,scope_id,line_key) DO UPDATE SET subject_id=EXCLUDED.subject_id
    RETURNING line_key AS key,subject_id AS "subjectId"`,
      [ws, scope, key, subject],
    )
  ).rows[0];
}

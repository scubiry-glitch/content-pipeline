// api/src/modules/content-library/views/mutations.ts
// A3.3 图谱人工操作（改主体走 kernel/registry 公开接口；移领域写 content_dashboard_config override）
import { renameEntry, type RegistryTx } from '../../../kernel/registry/index.js';

export async function renameSubjectEntry(
  db: RegistryTx,
  workspaceId: string,
  subjectId: string,
  name: string,
  renameFn: typeof renameEntry = renameEntry,
) {
  const found = (
    await db.query(
      `SELECT id, name, kind FROM kernel_registry_entries
       WHERE workspace_id = $1 AND id = $2 AND state IN ('candidate', 'confirmed')`,
      [workspaceId, subjectId],
    )
  ).rows[0];
  if (!found) return undefined;
  return renameFn(db, workspaceId, subjectId, name);
}

export async function moveSubjectToDomain(
  db: RegistryTx,
  workspaceId: string,
  subjectId: string,
  domainId: string,
) {
  const subject = (
    await db.query(
      `SELECT id, name FROM kernel_registry_entries
       WHERE workspace_id = $1 AND id = $2 AND state IN ('candidate', 'confirmed')`,
      [workspaceId, subjectId],
    )
  ).rows[0];
  if (!subject) return undefined;

  const domain = (
    await db.query(
      `SELECT external_id, data FROM content_dashboard_config
       WHERE workspace_id = $1 AND kind = 'domain' AND external_id = $2`,
      [workspaceId, domainId],
    )
  ).rows[0];
  if (!domain) return undefined;

  await db.query(
    `INSERT INTO content_dashboard_config (workspace_id, kind, external_id, data, subject_id)
     VALUES ($1, 'override', $2, $3::jsonb, $4)
     ON CONFLICT (workspace_id, kind, external_id)
     DO UPDATE SET data = EXCLUDED.data, subject_id = EXCLUDED.subject_id`,
    [workspaceId, subject.name, JSON.stringify({ domainId }), subject.id],
  );

  return {
    subjectId: String(subject.id),
    subjectName: String(subject.name),
    domainId: String(domain.external_id),
    domainName: String(domain.data?.name ?? domain.external_id),
  };
}

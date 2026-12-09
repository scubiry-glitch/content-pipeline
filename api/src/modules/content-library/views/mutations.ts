// api/src/modules/content-library/views/mutations.ts
// A3.3 图谱人工操作（改主体/新建主体走 kernel/registry 公开接口；移领域写 content_dashboard_config override）
import { createEntry, matchEntries, renameEntry, type RegistryTx } from '../../../kernel/registry/index.js';

/**
 * 新建主体（confirmed 立即可用）。同名（含别名）confirmed 主体已存在时返回 undefined，由路由转 409。
 * createFn/matchFn 可注入供测试；默认走 kernel/registry 公开接口。
 */
export async function createSubjectEntry(
  db: RegistryTx,
  workspaceId: string,
  name: string,
  createFn: typeof createEntry = createEntry,
  matchFn: typeof matchEntries = matchEntries,
) {
  const dup = await matchFn(db, workspaceId, { kind: 'entity', role: 'subject', name });
  if (dup.length > 0) return undefined;
  return createFn(db, workspaceId, { kind: 'entity', role: 'subject', name, state: 'confirmed' });
}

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

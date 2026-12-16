import type { StorylineQueryClient } from '../storylines/repository.js';

/** 输入只取已投影的文档。原分面已移除、候选及撤销的身份都不展示。 */
export async function documentParties(db: StorylineQueryClient, ws: string, ids: string[]) {
  const index = new Map<string, Array<{ id: string; name: string; role: 'org' | 'person' }>>();
  if (!ids.length || !(await db.query("SELECT to_regclass('content_party_links') IS NOT NULL AS ready")).rows[0]?.ready)
    return index;
  const { rows } = await db.query(
    `SELECT DISTINCT l.asset_id, e.id, e.name, e.role
       FROM content_party_links l
       JOIN kernel_registry_entries e ON e.workspace_id=l.workspace_id AND e.id=l.entry_id
       JOIN content_document_facets f ON f.workspace_id=l.workspace_id AND f.asset_id=l.asset_id
         AND f.kind='party' AND f.value=l.value
      WHERE l.workspace_id=$1 AND l.asset_id=ANY($2::text[]) AND l.state='confirmed'
        AND e.kind='entity' AND e.role IN ('person','org') AND e.state='confirmed'
      ORDER BY l.asset_id, e.name, e.id`, [ws, ids],
  );
  for (const row of rows) {
    const list = index.get(row.asset_id) ?? [];
    list.push({ id: row.id, name: row.name, role: row.role });
    index.set(row.asset_id, list);
  }
  return index;
}

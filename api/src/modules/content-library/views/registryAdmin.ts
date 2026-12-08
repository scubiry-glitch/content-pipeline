// api/src/modules/content-library/views/registryAdmin.ts
// A3.6 概念 / 路由管理页的后端适配（所有写操作严格经 kernel/registry 公开接口）
import {
  addAlias,
  createEntry,
  decideEntry,
  type NewEntry,
  type RegistryAxis,
  type RegistryKind,
  type RegistryTx,
} from '../../../kernel/registry/index.js';

export interface WorkspaceRegistryEntryView {
  id: string;
  kind: RegistryKind;
  name: string;
  state: 'candidate' | 'confirmed' | 'rejected' | 'merged';
  axis: RegistryAxis | null;
  role?: string;
  external_key?: string | null;
  aliases: string[];
}

export async function listWorkspaceRegistryEntries(
  db: RegistryTx,
  workspaceId: string,
  filters: { kind?: RegistryKind; state?: string; q?: string; limit?: number } = {},
): Promise<WorkspaceRegistryEntryView[]> {
  const res = await db.query(
    `SELECT e.id, e.kind, e.name, e.state, e.axis, e.role, e.external_key,
       COALESCE(
         ARRAY(SELECT a.alias FROM kernel_registry_aliases a WHERE a.workspace_id = e.workspace_id AND a.entry_id = e.id ORDER BY a.alias),
         '{}'::text[]
       ) AS aliases
     FROM kernel_registry_entries e
     WHERE e.workspace_id = $1
       AND ($2::text IS NULL OR e.kind = $2)
       AND ($3::text IS NULL OR e.state = $3)
       AND ($4::text IS NULL OR e.name ILIKE '%' || $4 || '%')
     ORDER BY CASE e.state WHEN 'candidate' THEN 0 WHEN 'confirmed' THEN 1 ELSE 2 END, e.name, e.id
     LIMIT $5`,
    [
      workspaceId,
      filters.kind ?? null,
      filters.state ?? null,
      filters.q?.trim() || null,
      filters.limit ?? 200,
    ],
  );
  return res.rows as WorkspaceRegistryEntryView[];
}

export async function createWorkspaceRegistryEntry(
  db: RegistryTx,
  workspaceId: string,
  entry: NewEntry,
  createFn: typeof createEntry = createEntry,
) {
  return createFn(db, workspaceId, entry);
}

export async function decideWorkspaceRegistryEntry(
  db: RegistryTx,
  workspaceId: string,
  id: string,
  state: 'confirmed' | 'rejected',
  decideFn: typeof decideEntry = decideEntry,
) {
  return decideFn(db, workspaceId, id, state);
}

export async function addWorkspaceRegistryAlias(
  db: RegistryTx,
  workspaceId: string,
  id: string,
  alias: string,
  addAliasFn: typeof addAlias = addAlias,
): Promise<WorkspaceRegistryEntryView | undefined> {
  await addAliasFn(db, workspaceId, id, alias);
  const res = await db.query(
    `SELECT e.id, e.kind, e.name, e.state, e.axis, e.role, e.external_key,
       COALESCE(
         ARRAY(SELECT a.alias FROM kernel_registry_aliases a WHERE a.workspace_id = e.workspace_id AND a.entry_id = e.id ORDER BY a.alias),
         '{}'::text[]
       ) AS aliases
     FROM kernel_registry_entries e
     WHERE e.workspace_id = $1 AND e.id = $2`,
    [workspaceId, id],
  );
  return res.rows[0] as WorkspaceRegistryEntryView | undefined;
}

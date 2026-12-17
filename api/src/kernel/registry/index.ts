// Public registry contract. Mutating operations use a workspace transaction supplied by the caller.
export interface RegistryTx {
  query(sql: string, params?: any[]): Promise<{rows: any[]}>;
}
export type RegistryKind = 'axis' | 'topic' | 'entity' | 'scope';
export type RegistryAxis = 'people' | 'projects' | 'knowledge';
/** 状态的完整集合：candidate/confirmed 可演进，rejected 与 merged 是终态。 */
export type RegistryState = 'candidate' | 'confirmed' | 'rejected' | 'merged';
export interface NewEntry {
  kind: RegistryKind;
  name: string;
  role?: string;
  axis?: RegistryAxis;
  parentId?: string;
  externalKey?: string;
  state?: 'candidate' | 'confirmed';
}
const visible = '(workspace_id=$1 OR workspace_id IN (SELECT id FROM _shared_workspace_ids))';

export async function createEntry(tx: RegistryTx, ws: string, entry: NewEntry) {
  const {rows} = await tx.query(`INSERT INTO kernel_registry_entries
    (workspace_id,kind,name,role,axis,parent_id,external_key,state)
    SELECT $1,$2,btrim($3),$4,$5,$6,$7,$8 WHERE $6::uuid IS NULL OR EXISTS (
      SELECT 1 FROM kernel_registry_entries WHERE id=$6 AND ${visible} AND kind='axis' AND axis=$5 AND state='confirmed'
    ) RETURNING *`, [ws,entry.kind,entry.name,entry.role ?? '',entry.axis ?? null,entry.parentId ?? null,entry.externalKey ?? null,entry.state ?? 'candidate']);
  if (!rows.length) throw Object.assign(new Error('Invalid registry parent'),{code:'23514'});
  return rows[0];
}

export async function addAlias(tx: RegistryTx, ws: string, id: string, alias: string) {
  await tx.query(`INSERT INTO kernel_registry_aliases(workspace_id,entry_id,alias) SELECT $1,id,$3
    FROM kernel_registry_entries WHERE id=$2 AND ${visible} AND state IN ('candidate','confirmed')
    ON CONFLICT DO NOTHING`, [ws,id,alias]);
}

/**
 * 幂等创建：唯一键冲突时不报错，按 `externalKey` 回查既有行返回。
 * 与 createEntry 的区别是不做 parent 校验（调用方已知 parent 语义）、也不抛 23514。
 * 只在需要「有则复用、无则新建」的流程里用；纯新建请走 createEntry。
 */
export async function ensureEntry(
  tx: RegistryTx,
  ws: string,
  entry: NewEntry,
  resumeStates: readonly RegistryState[] = ['candidate'],
) {
  const {rows} = await tx.query(`INSERT INTO kernel_registry_entries
    (workspace_id,kind,name,role,axis,parent_id,external_key,state)
    SELECT $1,$2,btrim($3),$4,$5,$6,$7,$8 ON CONFLICT DO NOTHING RETURNING *`,
    [ws,entry.kind,entry.name,entry.role ?? '',entry.axis ?? null,entry.parentId ?? null,entry.externalKey ?? null,entry.state ?? 'candidate']);
  if (rows.length) return rows[0];
  if (!entry.externalKey) return undefined;
  return (await tx.query(`SELECT * FROM kernel_registry_entries
    WHERE workspace_id=$1 AND external_key=$2 AND state=ANY($3::text[]) ORDER BY id LIMIT 1`,
    [ws,entry.externalKey,[...resumeStates]])).rows[0];
}

/** 重新绑定外部主键（如候选确认后指向业务侧的 scope id）。 */
export async function setExternalKey(tx: RegistryTx, ws: string, id: string, externalKey: string) {
  return (await tx.query(`UPDATE kernel_registry_entries SET external_key=$3
    WHERE workspace_id=$1 AND id=$2 AND state IN ('candidate','confirmed') RETURNING *`,
    [ws,id,externalKey])).rows[0];
}

/** 按名称键在指定状态里找已存在的身份（name_key 归一化在库内完成）。 */
export async function findEntryByName(tx: RegistryTx, ws: string,
  match: {kind: RegistryKind; name: string; role?: string; states: readonly RegistryState[]}) {
  return (await tx.query(`SELECT * FROM kernel_registry_entries
    WHERE workspace_id=$1 AND kind=$2 AND ($3::text IS NULL OR role=$3)
    AND name_key=kernel_registry_key($4) AND state=ANY($5::text[]) ORDER BY id LIMIT 1`,
    [ws,match.kind,match.role ?? null,match.name,[...match.states]])).rows[0];
}

/** 人工裁决终态：confirmed / rejected / merged（merged 需要给出并入目标）。 */
export async function settleEntry(tx: RegistryTx, ws: string, id: string,
  state: 'confirmed'|'rejected'|'merged', mergedInto: string | null = null) {
  return (await tx.query(`UPDATE kernel_registry_entries SET state=$3,merged_into=$4
    WHERE workspace_id=$1 AND id=$2 AND state IN ('candidate','confirmed') RETURNING *`,
    [ws,id,state,mergedInto])).rows[0];
}

export async function renameEntry(tx: RegistryTx, ws: string, id: string, name: string) {
  const {rows} = await tx.query(`WITH old AS MATERIALIZED (
      SELECT * FROM kernel_registry_entries WHERE workspace_id=$1 AND id=$2 AND state IN ('candidate','confirmed') FOR UPDATE
    ), alias AS (INSERT INTO kernel_registry_aliases(workspace_id,entry_id,alias)
      SELECT workspace_id,id,name FROM old WHERE name<>btrim($3) ON CONFLICT DO NOTHING)
    UPDATE kernel_registry_entries n SET name=btrim($3) FROM old WHERE n.id=old.id RETURNING n.*`, [ws,id,name]);
  return rows[0];
}

export async function decideEntry(tx: RegistryTx, ws: string, id: string, state: 'confirmed'|'rejected') {
  return (await tx.query(`UPDATE kernel_registry_entries SET state=$3 WHERE workspace_id=$1 AND id=$2
    AND state IN ('candidate',$3) AND $3 IN ('confirmed','rejected') RETURNING *`, [ws,id,state])).rows[0];
}

export async function listReviewQueue(tx: RegistryTx, ws: string) {
  return (await tx.query("SELECT * FROM kernel_registry_entries WHERE workspace_id=$1 AND state='candidate' ORDER BY created_at,id",[ws])).rows;
}

/** Matched identities in stable order. Homonyms in different branches stay distinct. */
export async function matchEntries(tx: RegistryTx, ws: string,
  match: {kind:RegistryKind; name:string; axis?:RegistryAxis; parentId?:string; role?:string}) {
  return (await tx.query(`WITH RECURSIVE available AS (
    SELECT * FROM kernel_registry_entries WHERE ${visible}
  ), matches(id) AS (
    SELECT n.id FROM available n WHERE n.kind=$2 AND ($4::text IS NULL OR n.axis=$4)
      AND ($5::uuid IS NULL OR n.parent_id=$5) AND ($6::text IS NULL OR n.role=$6)
      AND (n.name_key=kernel_registry_key($3) OR n.id IN (
        SELECT entry_id FROM kernel_registry_aliases WHERE ${visible} AND alias_key=kernel_registry_key($3)))
    UNION
    SELECT n.merged_into FROM available n JOIN matches m ON m.id=n.id WHERE n.state='merged'
  ) SELECT n.* FROM available n JOIN matches m ON m.id=n.id WHERE n.state='confirmed'
    ORDER BY (n.workspace_id=$1) DESC,n.name_key,n.id`, [ws,match.kind,match.name,match.axis??null,match.parentId??null,match.role??null])).rows;
}

export async function mergeEntries(tx: RegistryTx, ws: string, source: string, target: string) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('registry-merge:'||$1))",[ws]);
  const {rows} = await tx.query(`WITH pair AS MATERIALIZED (
      SELECT s.id,s.state,t.id AS target_id FROM kernel_registry_entries s JOIN kernel_registry_entries t
        ON t.workspace_id=s.workspace_id AND t.kind=s.kind AND t.axis IS NOT DISTINCT FROM s.axis
        AND t.parent_id IS NOT DISTINCT FROM s.parent_id AND t.role=s.role
      WHERE s.workspace_id=$1 AND s.id=$2 AND t.id=$3 AND s.id<>t.id AND s.state IN ('confirmed','candidate')
        AND t.state='confirmed' FOR UPDATE OF s,t
    ), moved AS (UPDATE kernel_registry_entries n SET state='merged',merged_into=pair.target_id FROM pair
      WHERE n.id=pair.id RETURNING n.id)
    INSERT INTO kernel_registry_merges(workspace_id,source_id,target_id,previous_state)
      SELECT $1,pair.id,pair.target_id,pair.state FROM pair JOIN moved USING(id) RETURNING *`,[ws,source,target]);
  if (!rows.length) throw new Error('Merge requires compatible entries and a confirmed target in this workspace');
  return rows[0];
}

export async function undoMerge(tx: RegistryTx, ws: string, logId: string) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('registry-merge:'||$1))",[ws]);
  return (await tx.query(`WITH undone AS (UPDATE kernel_registry_merges SET undone_at=now()
    WHERE workspace_id=$1 AND id=$2 AND undone_at IS NULL RETURNING *)
    UPDATE kernel_registry_entries n SET state=u.previous_state,merged_into=NULL FROM undone u
      WHERE n.workspace_id=$1 AND n.id=u.source_id AND n.merged_into=u.target_id RETURNING n.*`,[ws,logId])).rows[0];
}

export async function attachTopic(tx: RegistryTx, ws: string, topic: string, node: string,
  state: 'proposed'|'active'|'rejected'|'retracted') {
  return (await tx.query(`INSERT INTO kernel_registry_mounts(workspace_id,topic_id,node_id,state)
    SELECT $1,$2,$3,$4 WHERE EXISTS(SELECT 1 FROM kernel_registry_entries WHERE ${visible} AND id=$2 AND kind='topic'
      AND state IN ('candidate','confirmed')) AND EXISTS(SELECT 1 FROM kernel_registry_entries
      WHERE ${visible} AND id=$3 AND kind='axis' AND state='confirmed')
    ON CONFLICT(workspace_id,topic_id,node_id) DO UPDATE SET state=EXCLUDED.state
      WHERE EXCLUDED.state<>'proposed' OR kernel_registry_mounts.state='proposed' RETURNING *`,[ws,topic,node,state])).rows[0];
}

/** Read the current identity for each original UUID, including inherited confirmed topics. */
export async function resolveTopicEntries(tx: RegistryTx, ws: string, ids: string[]) {
  return (await tx.query(`WITH RECURSIVE topics(origin,id,name,state,merged_into) AS (
    SELECT id,id,name,state,merged_into FROM kernel_registry_entries WHERE id=ANY($2::uuid[]) AND kind='topic' AND ${visible}
    UNION SELECT t.origin,n.id,n.name,n.state,n.merged_into FROM topics t JOIN
      (SELECT * FROM kernel_registry_entries WHERE kind='topic' AND ${visible}) n ON n.id=t.merged_into WHERE t.state='merged'
  ) SELECT origin,id,name,state FROM topics WHERE state IN ('candidate','confirmed')`, [ws, ids])).rows;
}

/** Human confirmation activates only pending suggestions whose endpoints are still visible. */
export async function confirmProposedMounts(tx: RegistryTx, ws: string, topic: string) {
  const [entry] = await resolveTopicEntries(tx, ws, [topic]);
  if (entry?.state !== 'confirmed') return [];
  return (await tx.query(`UPDATE kernel_registry_mounts m SET state='active'
    WHERE m.workspace_id=$1 AND m.topic_id=$2 AND m.state='proposed'
    AND EXISTS(SELECT 1 FROM kernel_registry_entries WHERE id=m.node_id AND kind='axis' AND state='confirmed' AND ${visible})
    RETURNING m.node_id`, [ws, topic])).rows;
}

/** Follow merge pointers when reading assignments; undo restores the original links verbatim. */
export async function listMounts(tx: RegistryTx, ws: string, topicId?: string) {
  return (await tx.query(`WITH RECURSIVE entries AS (
      SELECT id,state,merged_into FROM kernel_registry_entries WHERE ${visible}
    ), roots(origin,id,state,merged_into) AS (
      SELECT id,id,state,merged_into FROM entries
      UNION ALL SELECT r.origin,n.id,n.state,n.merged_into FROM roots r JOIN entries n ON n.id=r.merged_into
    ), resolved AS (SELECT origin,id FROM roots WHERE state IN ('confirmed','candidate'))
    SELECT DISTINCT ON (m.topic_id,m.node_id) m.topic_id AS original_topic_id,m.node_id AS original_node_id,
      topic.id AS topic_id,node.id AS node_id,m.state,m.workspace_id
    FROM (SELECT * FROM kernel_registry_mounts WHERE ${visible}) m
    JOIN resolved topic ON topic.origin=m.topic_id JOIN resolved node ON node.origin=m.node_id
    WHERE ($2::uuid IS NULL OR topic.id=(SELECT id FROM resolved WHERE origin=$2))
    ORDER BY m.topic_id,m.node_id,(m.workspace_id=$1) DESC,m.workspace_id`,[ws,topicId??null])).rows;
}

export { registryGraphCatalog, registrySubjectDomainReady, setRegistrySubjectDomain } from './subjectDomains.js';

export async function renameSubject(tx: RegistryTx, ws: string, id: string, name: string) {
  const subject = await tx.query(
    `SELECT id FROM kernel_registry_entries WHERE workspace_id=$1 AND id=$2
    AND kind='entity' AND role='subject' AND state='confirmed' FOR UPDATE`,
    [ws, id],
  );
  if (!subject.rows.length) return undefined;
  const row = await renameEntry(tx, ws, id, name);
  return { id: row.id, name: row.name };
}

/** Workspace-owned concepts, including unattached entries. Shared vocabulary stays outside this editor. */
export async function workspaceConcepts(tx: RegistryTx, ws: string) {
  const entries = (
    await tx.query(
      `SELECT id,name,kind,axis,parent_id AS "parentId" FROM kernel_registry_entries
    WHERE workspace_id=$1 AND kind IN ('topic','axis') AND state='confirmed' ORDER BY kind,axis,name_key,id`,
      [ws],
    )
  ).rows;
  const mounts = (await listMounts(tx, ws)).filter((row) => row.workspace_id === ws && row.state === 'active');
  const ids = new Set(entries.map((e) => e.id));
  return { entries, mounts: mounts.filter((m) => ids.has(m.topic_id) && ids.has(m.node_id)) };
}
export async function renameConcept(tx: RegistryTx, ws: string, id: string, name: string) {
  const row = await tx.query(
    "SELECT 1 FROM kernel_registry_entries WHERE workspace_id=$1 AND id=$2 AND kind IN ('axis','topic') AND state='confirmed' FOR UPDATE",
    [ws, id],
  );
  return row.rows.length ? renameEntry(tx, ws, id, name) : undefined;
}
export async function setConceptMount(
  tx: RegistryTx,
  ws: string,
  topic: string,
  node: string,
  active: boolean,
) {
  const pair = await tx.query(
    `SELECT id FROM kernel_registry_entries WHERE workspace_id=$1 AND state='confirmed'
    AND ((id=$2 AND kind='topic') OR (id=$3 AND kind='axis')) ORDER BY id FOR UPDATE`,
    [ws, topic, node],
  );
  if (pair.rows.length !== 2) return undefined;
  if (!active) {
    for (const m of await listMounts(tx, ws, topic)) {
      if (m.workspace_id === ws && m.node_id === node && m.state === 'active')
        await tx.query(
          "UPDATE kernel_registry_mounts SET state='retracted' WHERE workspace_id=$1 AND topic_id=$2 AND node_id=$3",
          [ws, m.original_topic_id, m.original_node_id],
        );
    }
  }
  return attachTopic(tx, ws, topic, node, active ? 'active' : 'retracted');
}

export { subjectDirectory, type Subject, type SubjectKind } from './subjects.js';

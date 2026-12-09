import { createHash } from 'node:crypto';
import { reviewDocumentOwnership, type OwnershipDocument } from '../documents/ownership.js';
import { readDecisions } from './editorial.js';
import type { StorylineQueryClient } from './repository.js';
import { loadKnowledgeProjection, type KnowledgeProjection } from '../views/projection.js';

export async function ownershipReview(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
) {
  const nodes = p.nodes.filter((n) => n.kind === 'document');
  const ids = nodes.map((n) => n.id);
  const decisions = await readDecisions(db, ws, scope);
  const { rows: stored } = await db.query(
    `SELECT m.source_id AS id, s.topic_key AS key FROM content_storyline_members m
    JOIN content_storylines s ON (s.workspace_id,s.id)=(m.workspace_id,m.storyline_id)
    WHERE m.workspace_id=$1 AND m.source_kind='document' AND m.source_id=ANY($2::text[])
    AND s.scope_id IS NOT DISTINCT FROM $3::uuid AND s.merged_into IS NULL AND s.topic_assignment='manual'
    AND s.topic_key NOT LIKE 'agg:%' AND s.topic_key NOT LIKE 'route:%' AND m.event->>'routeId' IS NULL`,
    [ws, ids, scope],
  );
  const { rows: availability } = await db.query(
    "SELECT to_regclass('content_archive_imports') IS NOT NULL AS ledger",
  );
  const ledgerJoin = availability[0].ledger
    ? `LEFT JOIN (
    SELECT i.asset_id,array_agg(DISTINCT path) FILTER (WHERE path IS NOT NULL) AS paths,
      bool_or(i.metadata->>'confidentiality' IN ('internal','secret')) AS restricted FROM content_archive_imports i
    CROSS JOIN LATERAL unnest(ARRAY[i.metadata->>'path',i.metadata->>'sourcePath']) path
    WHERE i.workspace_id=$1 AND i.asset_id=ANY($2::text[]) GROUP BY i.asset_id
  ) receipt ON receipt.asset_id=a.id`
    : '';
  const { rows } = await db.query(
    `SELECT a.id, a.metadata->'archive'->>'category' AS category,
    left(a.content,4000) AS lead, (a.content ~* $3 OR a.metadata->'archive'->>'confidentiality' IN ('internal','secret')
      ${ledgerJoin ? 'OR receipt.restricted' : ''}) AS marker,
    array_remove(ARRAY[a.metadata->'archive'->>'path',a.metadata->'archive'->>'sourcePath'],NULL)
    ${ledgerJoin ? "|| coalesce(receipt.paths,'{}'::text[])" : ''} AS paths
    FROM assets a ${ledgerJoin} WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND a.confidentiality='public'
    AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE`,
    [
      ws,
      ids,
      'CONFIDENTIAL[[:space:]]+STRATEGY|(^|[\n\r])[[:blank:]#*]*(CONFIDENTIAL|商密|机密|仅限内部使用)[[:blank:]*]*([\n\r]|$)',
    ],
  );
  const source = new Map(rows.map((r) => [r.id, r]));
  const confirmed = new Map<string, string[]>(),
    excluded = new Map<string, string[]>();
  function add(map: Map<string, string[]>, id: string, key: string) {
    const list = map.get(id) ?? [];
    list.push(key);
    map.set(id, list);
  }
  for (const m of stored) add(confirmed, m.id, m.key);
  for (const m of decisions) if (m.kind === 'document') add(m.included ? confirmed : excluded, m.id, m.key);
  const docs = nodes.map((n): OwnershipDocument => {
    const data = source.get(n.id);
    if (!data) throw Error('文档可见范围已变化，请重新复核');
    return {
      id: n.id,
      title: n.title,
      lineKeys: n.lineKeys,
      contentLead: data.lead ?? '',
      category: data.category,
      paths: data.paths.filter(Boolean),
      clearanceMarker: data.marker === true,
      confirmed: confirmed.get(n.id) ?? [],
      excluded: excluded.get(n.id) ?? [],
    };
  });
  const labels = new Map(p.lines.map((l) => [l.key, l.label]));
  const items = reviewDocumentOwnership(docs).map((item) => ({
    ...item,
    lineLabel: item.lineKey ? labels.get(item.lineKey) : null,
  }));
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([ws, scope, items]))
    .digest('hex');
  return { items, fingerprint };
}

const conflict = (message: string) => Object.assign(new Error(message), { statusCode: 409 });

/** Caller owns one serializable transaction. Declines to overwrite any earlier membership decision. */
export async function applyOwnershipReview(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  fingerprint: string,
) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    JSON.stringify(['storyline-rules', ws, scope]),
  ]);
  const before = await loadKnowledgeProjection(db, ws, scope);
  const review = await ownershipReview(db, ws, scope, before);
  if (review.fingerprint !== fingerprint) throw conflict('归属依据已有变化，请刷新复核结果');
  const proposed = review.items.filter((item) => item.lineKey !== null);
  const ids = proposed.map((item) => item.id);
  if (proposed.length) {
    const written = await db.query(
      `INSERT INTO content_storyline_member_decisions(workspace_id,scope_id,line_key,source_kind,source_id,included)
      SELECT $1::uuid,$2::uuid,line,'document',id,true FROM unnest($3::text[],$4::text[]) AS batch(id,line)
      ON CONFLICT DO NOTHING RETURNING source_id`,
      [ws, scope, ids, proposed.map((item) => item.lineKey)],
    );
    if (written.rows.length !== ids.length) throw conflict('成员决定已有变化，请重新复核');
  }
  const after = proposed.length ? await loadKnowledgeProjection(db, ws, scope) : before;
  const docs = new Map(after.nodes.filter((n) => n.kind === 'document').map((n) => [n.id, n]));
  let remaining = 0;
  for (const item of review.items) {
    const keys = docs.get(item.id)?.lineKeys;
    if (item.lineKey === null && keys?.length === 0) remaining++;
    else if (!item.lineKey || keys?.length !== 1 || keys[0] !== item.lineKey)
      throw conflict('故事线归属回读不一致，此批已回滚');
  }
  return {
    data: { applied: ids.length, remaining },
    meta: after.meta(proposed.map((item) => ({ kind: 'document', id: item.id }))),
  };
}

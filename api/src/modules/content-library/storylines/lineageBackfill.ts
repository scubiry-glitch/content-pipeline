// storylines/lineageBackfill.ts — mn_topic_lineage → content_storylines 回填与逐行对账（ADR-006 P4.4）
//
// 由调用方管理事务（CLI：api/scripts/knowledge/lineage-backfill.ts）。所有函数只做本事务内的读写。
// 归属规则同 lineage-preflight.sql：scope 的工作区 ∪ 出生会议素材的工作区 ∪ 链内各会议素材的工作区，必须恰好一个。

import type { StorylineQueryClient } from './repository.js';

const ATTRIBUTION_CTE = `
meeting_refs AS (
  SELECT id, birth_meeting_id::text AS meeting FROM mn_topic_lineage WHERE birth_meeting_id IS NOT NULL
  UNION
  SELECT l.id, item->>'meeting_id' FROM mn_topic_lineage l
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(lineage_chain)='array' THEN lineage_chain ELSE '[]'::jsonb END
  ) item WHERE item->>'meeting_id' IS NOT NULL
), evidence AS (
  SELECT r.id, a.workspace_id, a.id IS NULL AS missing_ref
    FROM meeting_refs r LEFT JOIN assets a ON a.id = r.meeting
  UNION ALL
  SELECT l.id, s.workspace_id, l.scope_id IS NOT NULL AND s.id IS NULL
    FROM mn_topic_lineage l LEFT JOIN mn_scopes s ON s.id = l.scope_id
), per_line AS (
  SELECT l.id, l.scope_id,
         count(DISTINCT e.workspace_id) AS owners,
         min(e.workspace_id::text) AS workspace_id,
         bool_or(e.missing_ref) AS missing_ref,
         jsonb_typeof(l.lineage_chain) IS DISTINCT FROM 'array' OR EXISTS (
           SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.lineage_chain)='array'
             THEN l.lineage_chain ELSE '[]'::jsonb END) x WHERE NULLIF(x->>'meeting_id','') IS NULL
         ) AS invalid_chain
    FROM mn_topic_lineage l LEFT JOIN evidence e ON e.id = l.id
   GROUP BY l.id
)`;

export interface PreflightResult {
  total: number;
  globalScope: number;
  attributable: number;
  unowned: number;
  conflicting: number;
  missingReferences: number;
  invalidChains: number;
  needsReview: string[];
}

export async function preflight(db: StorylineQueryClient): Promise<PreflightResult> {
  const r = await db.query(`WITH ${ATTRIBUTION_CTE}
SELECT count(*)::int AS total,
       count(*) FILTER (WHERE scope_id IS NULL)::int AS global_scope,
       count(*) FILTER (WHERE owners = 1)::int AS attributable,
       count(*) FILTER (WHERE owners = 0)::int AS unowned,
       count(*) FILTER (WHERE owners > 1)::int AS conflicting,
       count(*) FILTER (WHERE missing_ref)::int AS missing_references,
       count(*) FILTER (WHERE invalid_chain)::int AS invalid_chains,
       COALESCE(array_agg(id::text ORDER BY id) FILTER (WHERE owners <> 1 OR missing_ref OR invalid_chain), '{}') AS needs_review
  FROM per_line`);
  const x = r.rows[0] ?? {};
  return {
    total: Number(x.total) || 0,
    globalScope: Number(x.global_scope) || 0,
    attributable: Number(x.attributable) || 0,
    unowned: Number(x.unowned) || 0,
    conflicting: Number(x.conflicting) || 0,
    missingReferences: Number(x.missing_references) || 0,
    invalidChains: Number(x.invalid_chains) || 0,
    needsReview: (x.needs_review ?? []).map(String),
  };
}

/** 复制全部旧行（保留原 UUID / scope / 名称 / 健康 / 时间 / mention_count / 链顺序）。可重复执行。 */
export async function copyLegacyLineage(db: StorylineQueryClient): Promise<{ storylines: number; members: number }> {
  const s = await db.query(`WITH ${ATTRIBUTION_CTE}
INSERT INTO content_storylines
  (id, workspace_id, scope_id, topic_key, label, label_source, birth_meeting_id, health_state,
   last_active_at, mention_count, created_at, updated_at)
SELECT l.id, p.workspace_id::uuid, l.scope_id,
       left(lower(btrim(regexp_replace(normalize(l.topic::text, NFKC), '\\s+', ' ', 'g'))), 200),
       l.topic, 'auto', l.birth_meeting_id, l.health_state, l.last_active_at, l.mention_count,
       l.created_at, l.updated_at
  FROM mn_topic_lineage l JOIN per_line p ON p.id = l.id
 WHERE p.owners = 1
ON CONFLICT (id) DO UPDATE SET
  workspace_id = EXCLUDED.workspace_id, scope_id = EXCLUDED.scope_id, topic_key = EXCLUDED.topic_key,
  label = CASE WHEN content_storylines.label_source = 'manual' THEN content_storylines.label ELSE EXCLUDED.label END,
  birth_meeting_id = EXCLUDED.birth_meeting_id, health_state = EXCLUDED.health_state,
  last_active_at = EXCLUDED.last_active_at, mention_count = EXCLUDED.mention_count,
  created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`);
  const m = await db.query(`
INSERT INTO content_storyline_members
  (workspace_id, storyline_id, ordinal, source_kind, source_id, role, decision_id, at, event)
SELECT cs.workspace_id, l.id, x.ord::int, 'meeting', x.e->>'meeting_id', COALESCE(x.e->>'role', 'mention'),
       NULLIF(x.e->>'decision_id', ''), x.e->>'at', x.e
  FROM mn_topic_lineage l
  JOIN content_storylines cs ON cs.id = l.id
  CROSS JOIN LATERAL jsonb_array_elements(l.lineage_chain) WITH ORDINALITY AS x(e, ord)
ON CONFLICT (storyline_id, source_kind, source_id, role, COALESCE(decision_id, ''))
DO UPDATE SET ordinal = EXCLUDED.ordinal, at = EXCLUDED.at, event = EXCLUDED.event,
              workspace_id = EXCLUDED.workspace_id`);
  return { storylines: s.rowCount ?? 0, members: m.rowCount ?? 0 };
}

export interface ReconcileResult {
  legacyRows: number;
  newRows: number;
  legacyOnly: number;
  newOnly: number;
  memberLegacyOnly: number;
  memberNewOnly: number;
  groupMismatches: number;
  diffIds: string[];
}

/** 按工作区 + scope 核对计数、双向 EXCEPT 逐行字段、逐成员核对（会议、角色、决策、顺序）。只比对旧表存在的 ID。 */
export async function reconcile(db: StorylineQueryClient): Promise<ReconcileResult> {
  const r = await db.query(`WITH ${ATTRIBUTION_CTE},
legacy AS (
  SELECT l.id, p.workspace_id::uuid AS workspace_id, l.scope_id, l.topic::text AS topic, l.birth_meeting_id,
         l.health_state::text AS health_state, l.last_active_at, l.lineage_chain, l.mention_count, l.created_at, l.updated_at
    FROM mn_topic_lineage l JOIN per_line p ON p.id = l.id
), nw AS (
  SELECT v.id, v.workspace_id, v.scope_id, v.topic::text, v.birth_meeting_id, v.health_state::text, v.last_active_at,
         v.lineage_chain, v.mention_count, v.created_at, v.updated_at
    FROM v_content_storyline_lineage v WHERE v.id IN (SELECT id FROM mn_topic_lineage)
), lo AS (SELECT * FROM legacy EXCEPT SELECT * FROM nw),
   no_ AS (SELECT * FROM nw EXCEPT SELECT * FROM legacy),
legacy_m AS (
  SELECT l.id, x.ord, x.e->>'meeting_id' AS meeting, x.e->>'role' AS role, x.e->>'decision_id' AS decision, x.e AS event
    FROM mn_topic_lineage l CROSS JOIN LATERAL jsonb_array_elements(l.lineage_chain) WITH ORDINALITY x(e, ord)
), new_m AS (
  SELECT m.storyline_id AS id, row_number() OVER (PARTITION BY m.storyline_id ORDER BY m.ordinal) AS ord,
         m.source_id AS meeting, m.role, m.decision_id AS decision, m.event
    FROM content_storyline_members m
   WHERE m.source_kind = 'meeting' AND m.storyline_id IN (SELECT id FROM mn_topic_lineage)
), mlo AS (SELECT * FROM legacy_m EXCEPT SELECT * FROM new_m),
   mno AS (SELECT * FROM new_m EXCEPT SELECT * FROM legacy_m),
groups AS (
  SELECT workspace_id, scope_id, count(*) AS n FROM legacy GROUP BY 1, 2
  EXCEPT
  SELECT workspace_id, scope_id, count(*) FROM nw GROUP BY 1, 2
)
SELECT (SELECT count(*) FROM legacy)::int AS legacy_rows,
       (SELECT count(*) FROM nw)::int AS new_rows,
       (SELECT count(*) FROM lo)::int AS legacy_only,
       (SELECT count(*) FROM no_)::int AS new_only,
       (SELECT count(*) FROM mlo)::int AS member_legacy_only,
       (SELECT count(*) FROM mno)::int AS member_new_only,
       (SELECT count(*) FROM groups)::int AS group_mismatches,
       COALESCE((SELECT array_agg(DISTINCT id::text) FROM (
         SELECT id FROM lo UNION SELECT id FROM no_ UNION SELECT id FROM mlo UNION SELECT id FROM mno) d), '{}') AS diff_ids`);
  const x = r.rows[0] ?? {};
  return {
    legacyRows: Number(x.legacy_rows) || 0,
    newRows: Number(x.new_rows) || 0,
    legacyOnly: Number(x.legacy_only) || 0,
    newOnly: Number(x.new_only) || 0,
    memberLegacyOnly: Number(x.member_legacy_only) || 0,
    memberNewOnly: Number(x.member_new_only) || 0,
    groupMismatches: Number(x.group_mismatches) || 0,
    diffIds: (x.diff_ids ?? []).map(String),
  };
}

export function isClean(p: PreflightResult, r?: ReconcileResult): boolean {
  const preOk = p.needsReview.length === 0 && p.attributable === p.total;
  if (!r) return preOk;
  return preOk && r.legacyRows === r.newRows && r.legacyOnly === 0 && r.newOnly === 0
    && r.memberLegacyOnly === 0 && r.memberNewOnly === 0 && r.groupMismatches === 0;
}

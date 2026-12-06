// l3/derivedRefresher.ts — 派生字段刷新器（ADR-005 §5.3 / G3.1）
//
// 节点表上的状态 / 计数列只是缓存：由 mn_relations 中 status='active' 的边推导，只由这里写。
// 只刷新给定节点（事件驱动：relation.changed → affectedNodesFromRelations → refreshDerived）。
//
// 兼容规则：
//  - source='staged' 的行：没有边时回到基线（未完成 / 当前有效 / 未验证 / 未解决）
//  - 其他来源（oneshot / multi-axis 写入的旧数据）：只有存在相关边时才改写，没有边就不动
//  - 计数类列沿用 G0.2 的会议集合（metadata.*_meeting_ids + *_legacy_count 下限），把边上的会议并进去

import type { DatabaseAdapter } from '../types.js';

export interface NodeRef { type: string; id: string }

export const DERIVED_RULES: Record<string, { table: string; rels: string[]; sql: string }> = {
  // ── 承诺：最近一条 progresses / completes / cancels ──
  'mn.commitment': {
    table: 'mn_commitments',
    rels: ['progresses', 'completes', 'cancels'],
    sql: `
WITH ev AS (
  SELECT DISTINCT ON (r.dst_id) r.dst_id, r.rel, r.attrs
    FROM mn_relations r
   WHERE r.dst_type = 'mn.commitment' AND r.dst_id = ANY($1::uuid[])
     AND r.status = 'active' AND r.rel IN ('progresses','completes','cancels')
   ORDER BY r.dst_id, r.meeting_date DESC NULLS LAST, r.created_at DESC
), tgt AS (
  SELECT c.id, ev.rel, ev.attrs
    FROM mn_commitments c
    LEFT JOIN ev ON ev.dst_id = c.id
   WHERE c.id = ANY($1::uuid[]) AND c.node_status = 'active'
     AND (ev.dst_id IS NOT NULL OR c.source = 'staged')
)
UPDATE mn_commitments c
   SET state = CASE tgt.rel
                 WHEN 'completes' THEN 'done'
                 WHEN 'cancels'   THEN 'cancelled'
                 ELSE CASE WHEN c.state IN ('done','cancelled') THEN 'on_track' ELSE c.state END
               END,
       progress = CASE tgt.rel
                    WHEN 'completes'  THEN 1
                    WHEN 'cancels'    THEN c.progress
                    WHEN 'progresses' THEN COALESCE(
                      CASE WHEN (tgt.attrs->>'progress') ~ '^[0-9.]+$' THEN (tgt.attrs->>'progress')::numeric END,
                      c.progress)
                    ELSE CASE WHEN c.state IN ('done','cancelled') THEN 0 ELSE c.progress END
                  END,
       due_at = CASE WHEN tgt.rel = 'progresses' THEN COALESCE(mn_try_timestamptz(tgt.attrs->>'new_due'), c.due_at)
                     ELSE c.due_at END,
       updated_at = NOW()
  FROM tgt
 WHERE c.id = tgt.id`,
  },

  // ── 决策：supersedes（新 → 旧）决定 is_current / superseded_by_id；based_on（新 → 旧）决定 based_on_ids ──
  'mn.decision': {
    table: 'mn_decisions',
    rels: ['supersedes', 'based_on'],
    sql: `
WITH sup AS (
  SELECT DISTINCT ON (r.dst_id) r.dst_id, r.src_id
    FROM mn_relations r
   WHERE r.rel = 'supersedes' AND r.status = 'active'
     AND r.src_type = 'mn.decision' AND r.dst_type = 'mn.decision' AND r.dst_id = ANY($1::uuid[])
   ORDER BY r.dst_id, r.meeting_date DESC NULLS LAST, r.created_at DESC
), bo AS (
  SELECT r.src_id, array_agg(DISTINCT r.dst_id) AS ids
    FROM mn_relations r
   WHERE r.rel = 'based_on' AND r.status = 'active'
     AND r.src_type = 'mn.decision' AND r.dst_type = 'mn.decision' AND r.src_id = ANY($1::uuid[])
   GROUP BY r.src_id
), tgt AS (
  SELECT d.id, sup.src_id AS sup_by, bo.ids AS bo_ids
    FROM mn_decisions d
    LEFT JOIN sup ON sup.dst_id = d.id
    LEFT JOIN bo ON bo.src_id = d.id
   WHERE d.id = ANY($1::uuid[]) AND d.node_status = 'active'
     AND (sup.dst_id IS NOT NULL OR bo.src_id IS NOT NULL OR d.source = 'staged')
)
UPDATE mn_decisions d
   SET is_current = CASE WHEN tgt.sup_by IS NOT NULL THEN FALSE
                         WHEN d.source = 'staged' THEN TRUE
                         ELSE d.is_current END,
       superseded_by_id = CASE WHEN tgt.sup_by IS NOT NULL THEN tgt.sup_by
                               WHEN d.source = 'staged' THEN NULL
                               ELSE d.superseded_by_id END,
       based_on_ids = CASE WHEN d.source = 'staged' THEN COALESCE(tgt.bo_ids, '{}'::uuid[])
                           WHEN tgt.bo_ids IS NOT NULL THEN
                             ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(d.based_on_ids, '{}'::uuid[]) || tgt.bo_ids) x)
                           ELSE d.based_on_ids END,
       updated_at = NOW()
  FROM tgt
 WHERE d.id = tgt.id`,
  },

  // ── 假设：最近一条 confirms / falsifies ──
  'mn.assumption': {
    table: 'mn_assumptions',
    rels: ['confirms', 'falsifies'],
    sql: `
WITH ev AS (
  SELECT DISTINCT ON (r.dst_id) r.dst_id, r.rel
    FROM mn_relations r
   WHERE r.dst_type = 'mn.assumption' AND r.dst_id = ANY($1::uuid[])
     AND r.status = 'active' AND r.rel IN ('confirms','falsifies')
   ORDER BY r.dst_id, r.meeting_date DESC NULLS LAST, r.created_at DESC
), tgt AS (
  SELECT a.id, ev.rel
    FROM mn_assumptions a
    LEFT JOIN ev ON ev.dst_id = a.id
   WHERE a.id = ANY($1::uuid[]) AND a.node_status = 'active'
     AND (ev.dst_id IS NOT NULL OR a.source = 'staged')
)
UPDATE mn_assumptions a
   SET verification_state = CASE tgt.rel
                              WHEN 'confirms'  THEN 'confirmed'
                              WHEN 'falsifies' THEN 'falsified'
                              ELSE CASE WHEN a.verification_state IN ('confirmed','falsified') THEN 'unverified'
                                        ELSE a.verification_state END
                            END,
       updated_at = NOW()
  FROM tgt
 WHERE a.id = tgt.id`,
  },

  // ── 问题：re_raises（会议 → 问题）并入会议集合；resolves（决策 → 问题）→ resolved ──
  'mn.question': {
    table: 'mn_open_questions',
    rels: ['re_raises', 'resolves'],
    sql: `
WITH rr AS (
  SELECT r.dst_id, array_agg(DISTINCT r.meeting_id::text) AS mids
    FROM mn_relations r
   WHERE r.rel = 're_raises' AND r.status = 'active'
     AND r.dst_type = 'mn.question' AND r.dst_id = ANY($1::uuid[]) AND r.meeting_id IS NOT NULL
   GROUP BY r.dst_id
), lastm AS (
  SELECT DISTINCT ON (r.dst_id) r.dst_id, r.meeting_id
    FROM mn_relations r
   WHERE r.rel = 're_raises' AND r.status = 'active'
     AND r.dst_type = 'mn.question' AND r.dst_id = ANY($1::uuid[]) AND r.meeting_id IS NOT NULL
   ORDER BY r.dst_id, r.meeting_date DESC NULLS LAST, r.created_at DESC
), res AS (
  SELECT DISTINCT r.dst_id
    FROM mn_relations r
   WHERE r.rel = 'resolves' AND r.status = 'active'
     AND r.dst_type = 'mn.question' AND r.dst_id = ANY($1::uuid[])
), tgt AS (
  SELECT q.id, lastm.meeting_id AS last_mid, (res.dst_id IS NOT NULL) AS resolved,
         ARRAY(
           SELECT DISTINCT x FROM (
             SELECT jsonb_array_elements_text(
                      CASE WHEN jsonb_typeof(q.metadata->'raised_meeting_ids') = 'array'
                           THEN q.metadata->'raised_meeting_ids' ELSE '[]'::jsonb END) AS x
             UNION SELECT q.first_raised_meeting_id::text
             UNION SELECT unnest(COALESCE(rr.mids, '{}'::text[]))
           ) s WHERE x IS NOT NULL
         ) AS merged
    FROM mn_open_questions q
    LEFT JOIN rr ON rr.dst_id = q.id
    LEFT JOIN lastm ON lastm.dst_id = q.id
    LEFT JOIN res ON res.dst_id = q.id
   WHERE q.id = ANY($1::uuid[]) AND q.node_status = 'active'
     AND (rr.dst_id IS NOT NULL OR res.dst_id IS NOT NULL OR q.source = 'staged')
)
UPDATE mn_open_questions q
   SET metadata = jsonb_set(COALESCE(q.metadata, '{}'::jsonb), '{raised_meeting_ids}', to_jsonb(tgt.merged), true),
       times_raised = GREATEST(cardinality(tgt.merged), COALESCE((q.metadata->>'raised_meeting_ids_legacy_count')::int, 0), 1),
       last_raised_meeting_id = COALESCE(tgt.last_mid, q.last_raised_meeting_id),
       status = CASE WHEN tgt.resolved THEN 'resolved'
                     WHEN q.status = 'resolved' AND q.source = 'staged'
                       THEN CASE WHEN q.owner_person_id IS NOT NULL THEN 'assigned' ELSE 'open' END
                     ELSE q.status END,
       updated_at = NOW()
  FROM tgt
 WHERE q.id = tgt.id`,
  },

  // ── 风险：same_as 边把另一端的会议并入提及集合；热度沿用 riskHeatComputer 口径
  //    heat = 提及会议数 × 严重度系数(1/2/3/4) × (已采取行动 0.4 : 1)；趋势 = 近 30 天 vs 前 30 天 ──
  'mn.risk': {
    table: 'mn_risks',
    rels: ['same_as'],
    sql: `
WITH linked AS (
  SELECT r.dst_id AS risk_id, r.meeting_id::text AS mid
    FROM mn_relations r
   WHERE r.rel = 'same_as' AND r.status = 'active' AND r.dst_type = 'mn.risk' AND r.src_type = 'mn.risk'
     AND r.dst_id = ANY($1::uuid[]) AND r.meeting_id IS NOT NULL
  UNION
  SELECT r.src_id, o.metadata->>'firstRaisedMeetingId'
    FROM mn_relations r
    JOIN mn_risks o ON o.id = r.dst_id
   WHERE r.rel = 'same_as' AND r.status = 'active' AND r.dst_type = 'mn.risk' AND r.src_type = 'mn.risk'
     AND r.src_id = ANY($1::uuid[])
), tgt AS (
  SELECT k.id,
         ARRAY(
           SELECT DISTINCT x FROM (
             SELECT jsonb_array_elements_text(
                      CASE WHEN jsonb_typeof(k.metadata->'mentioned_meeting_ids') = 'array'
                           THEN k.metadata->'mentioned_meeting_ids' ELSE '[]'::jsonb END) AS x
             UNION SELECT k.metadata->>'firstRaisedMeetingId'
             UNION SELECT l.mid FROM linked l WHERE l.risk_id = k.id
           ) s WHERE x IS NOT NULL AND x <> ''
         ) AS merged
    FROM mn_risks k
   WHERE k.id = ANY($1::uuid[]) AND k.node_status = 'active'
     AND (EXISTS (SELECT 1 FROM linked l WHERE l.risk_id = k.id) OR k.source = 'staged')
), win AS (
  SELECT t.id,
         count(*) FILTER (WHERE m.meeting_date >= NOW() - INTERVAL '30 days') AS recent,
         count(*) FILTER (WHERE m.meeting_date <  NOW() - INTERVAL '30 days'
                            AND m.meeting_date >= NOW() - INTERVAL '60 days') AS prev
    FROM tgt t
    LEFT JOIN v_mn_meeting m ON m.id::text = ANY(t.merged)
   GROUP BY t.id
)
UPDATE mn_risks k
   SET metadata = jsonb_set(COALESCE(k.metadata, '{}'::jsonb), '{mentioned_meeting_ids}', to_jsonb(tgt.merged), true),
       mention_count = GREATEST(cardinality(tgt.merged), COALESCE((k.metadata->>'mentioned_meeting_ids_legacy_count')::int, 0), 1),
       heat_score = round((
                      GREATEST(cardinality(tgt.merged), COALESCE((k.metadata->>'mentioned_meeting_ids_legacy_count')::int, 0), 1)
                      * (CASE k.severity WHEN 'low' THEN 1 WHEN 'med' THEN 2 WHEN 'high' THEN 3 ELSE 4 END)
                      * (CASE WHEN k.action_taken THEN 0.4 ELSE 1 END))::numeric, 2),
       trend = CASE WHEN win.recent > win.prev THEN 'up' WHEN win.recent < win.prev THEN 'down' ELSE 'flat' END,
       updated_at = NOW()
  FROM tgt JOIN win ON win.id = tgt.id
 WHERE k.id = tgt.id`,
  },

  // ── 判断：reuses（会议 → 判断）并入 linked_meeting_ids ──
  'mn.judgment': {
    table: 'mn_judgments',
    rels: ['reuses'],
    sql: `
WITH ru AS (
  SELECT r.dst_id, array_agg(DISTINCT r.meeting_id) AS mids
    FROM mn_relations r
   WHERE r.rel = 'reuses' AND r.status = 'active'
     AND r.dst_type = 'mn.judgment' AND r.dst_id = ANY($1::uuid[]) AND r.meeting_id IS NOT NULL
   GROUP BY r.dst_id
), tgt AS (
  SELECT j.id,
         ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(j.linked_meeting_ids, '{}'::uuid[]) || ru.mids) x WHERE x IS NOT NULL) AS merged
    FROM mn_judgments j
    JOIN ru ON ru.dst_id = j.id
   WHERE j.id = ANY($1::uuid[]) AND j.node_status = 'active'
)
UPDATE mn_judgments j
   SET linked_meeting_ids = tgt.merged,
       reuse_count = GREATEST(cardinality(tgt.merged), COALESCE(j.reuse_count, 0)),
       updated_at = NOW()
  FROM tgt
 WHERE j.id = tgt.id`,
  },
};

const CHUNK = 1000;

/** 刷新给定节点的派生字段，返回每类实际写入的行数（不认识的类型跳过） */
export async function refreshDerived(db: DatabaseAdapter, refs: NodeRef[]): Promise<Record<string, number>> {
  const byType = new Map<string, string[]>();
  for (const r of refs) {
    if (!DERIVED_RULES[r.type] || !r.id) continue;
    const arr = byType.get(r.type) ?? [];
    if (!arr.includes(r.id)) arr.push(r.id);
    byType.set(r.type, arr);
  }
  const out: Record<string, number> = {};
  for (const [type, ids] of byType) {
    let n = 0;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const res = await db.query(DERIVED_RULES[type].sql, [ids.slice(i, i + CHUNK)]);
      n += (res as { rowCount?: number }).rowCount ?? 0;
    }
    out[type] = n;
  }
  return out;
}

type RelRow =
  | { src_type: string; src_id: string; dst_type: string; dst_id: string }
  | { srcType: string; srcId: string; dstType: string; dstId: string };

/** 一组边影响到的节点（两端，去重，保序） */
export function affectedNodesFromRelations(rows: RelRow[]): NodeRef[] {
  const out: NodeRef[] = [];
  const seen = new Set<string>();
  const push = (type: string, id: string) => {
    const k = `${type}|${id}`;
    if (!type || !id || seen.has(k)) return;
    seen.add(k);
    out.push({ type, id: String(id) });
  };
  for (const r of rows as any[]) {
    push(r.src_type ?? r.srcType, r.src_id ?? r.srcId);
    push(r.dst_type ?? r.dstType, r.dst_id ?? r.dstId);
  }
  return out;
}

/** 手动 / 回填用：刷新一个 workspace 内所有挂了 L2 边的节点 + staged 节点 */
export async function refreshWorkspace(
  db: DatabaseAdapter,
  workspaceId: string,
): Promise<{ nodes: number; updated: Record<string, number> }> {
  const types = Object.keys(DERIVED_RULES);
  const edges = await db.query(
    `SELECT DISTINCT t.type, t.id FROM (
       SELECT r.src_type AS type, r.src_id::text AS id FROM mn_relations r
        WHERE r.workspace_id = $1::uuid AND r.layer = 'L2'
       UNION
       SELECT r.dst_type, r.dst_id::text FROM mn_relations r
        WHERE r.workspace_id = $1::uuid AND r.layer = 'L2'
     ) t WHERE t.type = ANY($2::text[])`,
    [workspaceId, types],
  );
  const staged = await db.query(
    `SELECT 'mn.commitment' AS type, id::text FROM mn_commitments WHERE workspace_id = $1::uuid AND source = 'staged' AND node_status = 'active'
     UNION ALL SELECT 'mn.decision', id::text FROM mn_decisions WHERE workspace_id = $1::uuid AND source = 'staged' AND node_status = 'active'
     UNION ALL SELECT 'mn.assumption', id::text FROM mn_assumptions WHERE workspace_id = $1::uuid AND source = 'staged' AND node_status = 'active'
     UNION ALL SELECT 'mn.question', id::text FROM mn_open_questions WHERE workspace_id = $1::uuid AND source = 'staged' AND node_status = 'active'
     UNION ALL SELECT 'mn.risk', id::text FROM mn_risks WHERE workspace_id = $1::uuid AND source = 'staged' AND node_status = 'active'`,
    [workspaceId],
  );
  const refs: NodeRef[] = [];
  const seen = new Set<string>();
  for (const r of [...(edges.rows ?? []), ...(staged.rows ?? [])] as Array<{ type: string; id: string }>) {
    const k = `${r.type}|${r.id}`;
    if (!DERIVED_RULES[r.type] || seen.has(k)) continue;
    seen.add(k);
    refs.push({ type: r.type, id: r.id });
  }
  const updated = await refreshDerived(db, refs);
  return { nodes: refs.length, updated };
}

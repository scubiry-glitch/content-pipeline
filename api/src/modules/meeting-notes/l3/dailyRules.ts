// l3/dailyRules.ts — 每日规则任务（ADR-005 §4.4 L3 / §7.3 daily.tick / §8「定时」/ G3.3）
//
// 依赖时间流逝、纯 SQL 的规则，每天跑一次（meeting-notes scheduler 挂载，默认开启，MN_L3_DAILY_RULES=0 关闭）：
//
//  标记类（写 L3 规则边：src = dst = 节点，created_by='rule'，meeting_id 为空 → 同一节点只有一条，幂等）
//   - slipped     承诺：due_at 已过、未完成 / 未取消，之后 ≥ MN_L3_SLIPPED_MIN_MEETINGS（默认 2）场相关会议
//                 都没有 progresses / completes / cancels 边。相关会议 = 与承诺所在会议同 scope 的会议；
//                 承诺所在会议没有 scope 时取同 workspace。MN_L3_SLIPPED_ALIGNED_ONLY（默认 1）只数跑过 Stage 2
//                 的会议——没对齐过的会议"没提到"无从判断，避免误报。
//   - chronic     问题：times_raised ≥ MN_L3_CHRONIC_MIN（默认 3）且未解决。
//   - review_due  反事实：next_validity_check_at 已到，之后没有 validates / invalidates 边（到期提醒）。
//   不再满足条件的规则边标 retracted；human / rejected 边不动；attrs 没变化时不更新（不产生事件）。
//  其他
//   - endangered  议题（mn_topic_lineage）超过 MN_L3_ENDANGERED_DAYS（30）天没人提 → endangered，
//                 超过 MN_L3_DEAD_DAYS（90）天 → dead。只降级（复活由 topicLineage 计算负责）；所在 scope 标 dirty。
//   - integrity   关系完整性：端点不存在（或节点已 retracted）的边 → 非 human 的标 retracted，human 的只报告。
//
// 有变化的边按 workspace 发 relation.changed（cause='rule.daily'）→ G3.2 传播：
// 承诺 state=slipped、问题 status=chronic 由 DERIVED_RULES 写回缓存列，并标记相关 scope dirty。

import type { DatabaseAdapter, EventBusAdapter } from '../types.js';
import { emitRelationChanged } from './propagation.js';

export const DEFAULT_DAILY_CRON = '30 3 * * *';
export const DAILY_RULE_NAMES = ['slipped', 'chronic', 'review_due', 'endangered', 'integrity'] as const;
export type DailyRuleName = (typeof DAILY_RULE_NAMES)[number];

export function dailyRulesEnabled(): boolean {
  return process.env.MN_L3_DAILY_RULES !== '0';
}

function envInt(name: string, def: number, min = 0): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : def;
}

const NULL_UUID = '00000000-0000-0000-0000-000000000000';

/** 标记类规则的公共骨架：desired（workspace_id, id, attrs）→ upsert 规则边 + 撤回不再满足的 */
function markerSql(rel: string, nodeType: string, desired: string): string {
  return `/* l3:daily:${rel} */
WITH desired AS (
${desired}
), up AS (
  INSERT INTO mn_relations
    (workspace_id, src_type, src_id, dst_type, dst_id, rel, layer, meeting_id, evidence, attrs, created_by, status, prompt_version)
  SELECT d.workspace_id, '${nodeType}', d.id, '${nodeType}', d.id, '${rel}', 'L3', NULL, '[]'::jsonb, d.attrs, 'rule', 'active', 'l3.daily@v1'
    FROM desired d
  ON CONFLICT (src_type, src_id, dst_type, dst_id, rel, (COALESCE(meeting_id, '${NULL_UUID}'::uuid))) DO UPDATE
     SET attrs = EXCLUDED.attrs, status = 'active', updated_at = NOW()
   WHERE mn_relations.created_by = 'rule' AND mn_relations.status <> 'rejected'
     AND (mn_relations.status <> 'active' OR mn_relations.attrs IS DISTINCT FROM EXCLUDED.attrs)
  RETURNING id, workspace_id
), gone AS (
  UPDATE mn_relations r SET status = 'retracted', updated_at = NOW()
   WHERE r.rel = '${rel}' AND r.layer = 'L3' AND r.created_by = 'rule' AND r.status = 'active'
     AND r.src_type = '${nodeType}'
     AND NOT EXISTS (SELECT 1 FROM desired d WHERE d.id = r.src_id)
  RETURNING id, workspace_id
)
SELECT 'marked' AS kind, id::text AS id, workspace_id::text AS workspace_id FROM up
UNION ALL
SELECT 'retracted', id::text, workspace_id::text FROM gone`;
}

const ALIGNED_MEETING = `(
        EXISTS (SELECT 1 FROM mn_runs ru
                 WHERE ru.scope_kind = 'meeting' AND ru.scope_id::text = m.id
                   AND ru.metadata->>'mode' = 'staged'
                   AND ru.metadata->'staged'->'stage2' IS NOT NULL
                   AND ru.metadata->'staged'->'stage2'->>'error' IS NULL
                   AND ru.metadata->'staged'->'stage2'->>'skipped' IS NULL)
        OR EXISTS (SELECT 1 FROM mn_relations e
                    WHERE e.meeting_id::text = m.id AND e.layer = 'L2' AND e.prompt_version LIKE 'stage2@%'))`;

export const DAILY_MARKER_RULES: Record<
  'slipped' | 'chronic' | 'review_due',
  { nodeType: string; sql: string; params: (now: Date) => unknown[] }
> = {
  slipped: {
    nodeType: 'mn.commitment',
    params: (now) => [
      now.toISOString(),
      envInt('MN_L3_SLIPPED_MIN_MEETINGS', 2, 1),
      process.env.MN_L3_SLIPPED_ALIGNED_ONLY !== '0',
    ],
    sql: markerSql(
      'slipped',
      'mn.commitment',
      `  SELECT c.workspace_id, c.id,
         jsonb_build_object('due_at', c.due_at, 'meetings_since_due', count(DISTINCT m.id)) AS attrs
    FROM mn_commitments c
    JOIN v_mn_meeting m
      ON m.workspace_id = c.workspace_id
     AND m.meeting_date > c.due_at AND m.meeting_date <= $1::timestamptz
     AND m.id <> c.meeting_id::text
   WHERE c.node_status = 'active' AND c.workspace_id IS NOT NULL
     AND c.due_at IS NOT NULL AND c.due_at < $1::timestamptz
     AND c.state NOT IN ('done','cancelled')
     AND (NOT EXISTS (SELECT 1 FROM mn_scope_members s0 WHERE s0.meeting_id = c.meeting_id)
          OR EXISTS (SELECT 1 FROM mn_scope_members s1
                       JOIN mn_scope_members s2 ON s2.scope_id = s1.scope_id
                      WHERE s1.meeting_id = c.meeting_id AND s2.meeting_id::text = m.id))
     AND ($3::boolean = FALSE OR ${ALIGNED_MEETING})
     AND NOT EXISTS (SELECT 1 FROM mn_relations r
                      WHERE r.dst_type = 'mn.commitment' AND r.dst_id = c.id AND r.status = 'active'
                        AND r.rel IN ('progresses','completes','cancels') AND r.meeting_date > c.due_at)
   GROUP BY c.workspace_id, c.id, c.due_at
  HAVING count(DISTINCT m.id) >= $2::int`,
    ),
  },
  chronic: {
    nodeType: 'mn.question',
    params: () => [envInt('MN_L3_CHRONIC_MIN', 3, 1)],
    sql: markerSql(
      'chronic',
      'mn.question',
      `  SELECT q.workspace_id, q.id, jsonb_build_object('times_raised', q.times_raised) AS attrs
    FROM mn_open_questions q
   WHERE q.node_status = 'active' AND q.workspace_id IS NOT NULL
     AND q.status <> 'resolved' AND q.times_raised >= $1::int`,
    ),
  },
  review_due: {
    nodeType: 'mn.counterfactual',
    params: (now) => [now.toISOString()],
    sql: markerSql(
      'review_due',
      'mn.counterfactual',
      `  SELECT cf.workspace_id, cf.id,
         jsonb_build_object('check_at', cf.next_validity_check_at, 'current_validity', cf.current_validity) AS attrs
    FROM mn_counterfactuals cf
   WHERE cf.node_status = 'active' AND cf.workspace_id IS NOT NULL
     AND cf.next_validity_check_at IS NOT NULL AND cf.next_validity_check_at <= $1::timestamptz
     AND NOT EXISTS (SELECT 1 FROM mn_relations r
                      WHERE r.dst_type = 'mn.counterfactual' AND r.dst_id = cf.id AND r.status = 'active'
                        AND r.rel IN ('validates','invalidates')
                        AND r.meeting_date >= cf.next_validity_check_at)`,
    ),
  },
};

const SQL_ENDANGERED = `/* l3:daily:endangered */
WITH tgt AS (
  SELECT t.id, t.scope_id,
         CASE WHEN t.last_active_at < $1::timestamptz - make_interval(days => $3::int) THEN 'dead' ELSE 'endangered' END AS next_state
    FROM mn_topic_lineage t
   WHERE t.last_active_at IS NOT NULL
     AND t.last_active_at < $1::timestamptz - make_interval(days => $2::int)
     AND t.health_state <> 'dead'
), upd AS (
  UPDATE mn_topic_lineage t SET health_state = tgt.next_state, updated_at = NOW()
    FROM tgt
   WHERE t.id = tgt.id AND t.health_state <> tgt.next_state
  RETURNING t.health_state, t.scope_id
)
SELECT health_state, count(*)::int AS n,
       COALESCE(array_agg(DISTINCT scope_id::text) FILTER (WHERE scope_id IS NOT NULL), '{}'::text[]) AS scope_ids
  FROM upd GROUP BY health_state`;

/** 端点检查：带 node_status 的节点表要求 active；其他只要求存在；不认识的类型不检查 */
const ENDPOINT_CHECKS: Array<[string, string]> = [
  ['mn.decision', `NOT EXISTS (SELECT 1 FROM mn_decisions n WHERE n.id = e.x AND n.node_status = 'active')`],
  ['mn.commitment', `NOT EXISTS (SELECT 1 FROM mn_commitments n WHERE n.id = e.x AND n.node_status = 'active')`],
  ['mn.assumption', `NOT EXISTS (SELECT 1 FROM mn_assumptions n WHERE n.id = e.x AND n.node_status = 'active')`],
  ['mn.question', `NOT EXISTS (SELECT 1 FROM mn_open_questions n WHERE n.id = e.x AND n.node_status = 'active')`],
  ['mn.risk', `NOT EXISTS (SELECT 1 FROM mn_risks n WHERE n.id = e.x AND n.node_status = 'active')`],
  ['mn.judgment', `NOT EXISTS (SELECT 1 FROM mn_judgments n WHERE n.id = e.x AND n.node_status = 'active')`],
  ['mn.counterfactual', `NOT EXISTS (SELECT 1 FROM mn_counterfactuals n WHERE n.id = e.x AND n.node_status = 'active')`],
  ['mn.tension', `NOT EXISTS (SELECT 1 FROM mn_tensions n WHERE n.id = e.x)`],
  ['mn.meeting', `NOT EXISTS (SELECT 1 FROM assets n WHERE n.id = e.x::text)`],
  ['mn.person', `NOT EXISTS (SELECT 1 FROM mn_people n WHERE n.id = e.x)`],
  ['content.entity', `NOT EXISTS (SELECT 1 FROM content_entities n WHERE n.id = e.x)`],
  ['ce.entity', `NOT EXISTS (SELECT 1 FROM content_entities n WHERE n.id = e.x)`],
];

const SQL_INTEGRITY = `/* l3:daily:integrity */
WITH ends AS (
  SELECT r.id, r.created_by, r.src_type AS t, r.src_id AS x FROM mn_relations r WHERE r.status IN ('active','proposed')
  UNION ALL
  SELECT r.id, r.created_by, r.dst_type, r.dst_id FROM mn_relations r WHERE r.status IN ('active','proposed')
), bad AS (
  SELECT DISTINCT e.id, e.created_by
    FROM ends e
   WHERE CASE e.t
${ENDPOINT_CHECKS.map(([t, cond]) => `           WHEN '${t}' THEN ${cond}`).join('\n')}
           ELSE FALSE
         END
), upd AS (
  UPDATE mn_relations r
     SET status = 'retracted', updated_at = NOW(),
         attrs = COALESCE(r.attrs, '{}'::jsonb)
                 || jsonb_build_object('integrity', jsonb_build_object('at', $1::timestamptz, 'reason', 'dangling_endpoint'))
    FROM bad b
   WHERE r.id = b.id AND b.created_by <> 'human'
  RETURNING r.id, r.workspace_id
)
SELECT 'retracted' AS kind, id::text AS id, workspace_id::text AS workspace_id FROM upd
UNION ALL
SELECT 'human_dangling', r.id::text, r.workspace_id::text
  FROM bad b JOIN mn_relations r ON r.id = b.id
 WHERE b.created_by = 'human'`;

export interface DailyRulesReport {
  startedAt: string;
  durationMs: number;
  markers: Record<string, { marked: number; retracted: number }>;
  endangered: { endangered: number; dead: number; dirtyScopes: number };
  integrity: { retracted: number; humanDangling: number; humanDanglingIds: string[] };
  events: number;
  errors: string[];
}

export async function runDailyRules(
  deps: { db: DatabaseAdapter; eventBus?: EventBusAdapter | null },
  opts: { now?: Date; only?: DailyRuleName[] } = {},
): Promise<DailyRulesReport> {
  const now = opts.now ?? new Date();
  const t0 = Date.now();
  const want = (n: DailyRuleName) => !opts.only || opts.only.includes(n);
  const rep: DailyRulesReport = {
    startedAt: now.toISOString(),
    durationMs: 0,
    markers: {},
    endangered: { endangered: 0, dead: 0, dirtyScopes: 0 },
    integrity: { retracted: 0, humanDangling: 0, humanDanglingIds: [] },
    events: 0,
    errors: [],
  };
  const changed = new Map<string, string[]>(); // workspace → relation ids
  const addChanged = (ws: string | null | undefined, id: string) => {
    if (!ws || !id) return;
    const arr = changed.get(ws) ?? [];
    if (!arr.includes(id)) arr.push(id);
    changed.set(ws, arr);
  };

  for (const [name, rule] of Object.entries(DAILY_MARKER_RULES) as Array<[DailyRuleName, (typeof DAILY_MARKER_RULES)['slipped']]>) {
    if (!want(name)) continue;
    try {
      const rows = ((await deps.db.query(rule.sql, rule.params(now))).rows ?? []) as Array<{ kind: string; id: string; workspace_id: string }>;
      const s = { marked: 0, retracted: 0 };
      for (const r of rows) {
        if (r.kind === 'marked') s.marked += 1;
        else if (r.kind === 'retracted') s.retracted += 1;
        addChanged(r.workspace_id, r.id);
      }
      rep.markers[name] = s;
    } catch (e) {
      rep.errors.push(`${name}: ${(e as Error).message}`);
    }
  }

  if (want('endangered')) {
    try {
      const rows = ((await deps.db.query(SQL_ENDANGERED, [
        now.toISOString(),
        envInt('MN_L3_ENDANGERED_DAYS', 30, 1),
        envInt('MN_L3_DEAD_DAYS', 90, 1),
      ])).rows ?? []) as Array<{ health_state: string; n: number; scope_ids: string[] }>;
      const scopes = new Set<string>();
      for (const r of rows) {
        if (r.health_state === 'endangered') rep.endangered.endangered += Number(r.n) || 0;
        if (r.health_state === 'dead') rep.endangered.dead += Number(r.n) || 0;
        for (const s of r.scope_ids ?? []) if (s) scopes.add(s);
      }
      if (scopes.size > 0) {
        await deps.db.query(
          `UPDATE mn_scopes SET dirty_at = NOW(), dirty_reason = 'daily.endangered' WHERE id = ANY($1::uuid[])`,
          [[...scopes]],
        );
        rep.endangered.dirtyScopes = scopes.size;
      }
    } catch (e) {
      rep.errors.push(`endangered: ${(e as Error).message}`);
    }
  }

  if (want('integrity')) {
    try {
      const rows = ((await deps.db.query(SQL_INTEGRITY, [now.toISOString()])).rows ?? []) as Array<{ kind: string; id: string; workspace_id: string }>;
      for (const r of rows) {
        if (r.kind === 'retracted') {
          rep.integrity.retracted += 1;
          addChanged(r.workspace_id, r.id);
        } else if (r.kind === 'human_dangling') {
          rep.integrity.humanDangling += 1;
          if (rep.integrity.humanDanglingIds.length < 50) rep.integrity.humanDanglingIds.push(r.id);
        }
      }
    } catch (e) {
      rep.errors.push(`integrity: ${(e as Error).message}`);
    }
  }

  for (const [ws, ids] of changed) {
    for (let i = 0; i < ids.length; i += 500) {
      await emitRelationChanged(deps, { workspaceId: ws, relationIds: ids.slice(i, i + 500), cause: 'rule.daily' });
      rep.events += 1;
    }
  }
  rep.durationMs = Date.now() - t0;
  return rep;
}

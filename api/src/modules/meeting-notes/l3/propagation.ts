// l3/propagation.ts — relation.changed 传播（ADR-005 §7.3 / §8「事件驱动」/ G3.2）
//
// 触发方：stagedRunner（Stage 1.5 / Stage 2 / 重放写完边之后）、复核 confirm / reject、每日规则（G3.3）。
// 事件：eventBus 'mn.relation.changed'，载荷 { workspaceId?, relationIds?, meetingIds?, cause }。
//
// 传播（纯 SQL，只碰受影响的节点）：
//   1. 加载变化的边（按 id / 会议，含 retracted / rejected —— 撤掉的边同样要让端点回算）
//   2. 两端节点 → refreshDerived（§5.3 缓存列）
//   3. 决策 needs_review（L3 规则边，created_by='rule'，src = 原因节点）：
//        第 1 层 = 变化边上的决策 + 被变化假设 underpins 的决策；
//        之后逐层沿 based_on 找依赖它们的决策（上游先同步，下游才能看到上游的 needs_review），
//        层数上限 MN_L3_PROPAGATE_MAX_DEPTH（默认 3）。
//        原因：支撑它的假设被证伪 / 依赖的决策被推翻 / 依赖的决策本身 needs_review。
//        原因消失的旧规则边标 retracted；human 边永远不动（upsertRelation 自带保护）。
//   4. 风险热度：有 threatens / inverse_of 边指向上述决策或变化假设的风险 → 重算热度
//      （DERIVED_RULES['mn.risk']：目标决策 needs_review 或假设被证伪时乘 MN_L3_REVIEW_HEAT_BOOST）
//   5. 标记 dirty：边所在会议 + 受影响节点所属会议 / scope → mn_scopes.dirty_at；
//      完成后发 'mn.scope.dirty'
//   6. CEO L4 dirty（G4.3）：涉及的节点类型 → CEO 房间 → 命名生成项，写 ceo_l4_dirty
//      （scope 级 + workspace 级；MN_L3_CEO_DIRTY=0 关闭；CEO 表缺失时只记 error，不影响传播）
//
// 传播过程中写的规则边不再发 relation.changed（同一轮内已处理），避免循环。
// MN_L3_PROPAGATION=0 关闭订阅处理。同一 workspace 的传播在进程内串行。

import type { DatabaseAdapter, EventBusAdapter } from '../types.js';
import { refreshDerived, affectedNodesFromRelations, type NodeRef } from './derivedRefresher.js';
import { upsertRelation } from '../relations/relationStore.js';
import { WorkspaceLock } from '../runs/workspaceLock.js';
import { createPool } from '../../../db/connection.js';
import { markCeoL4Dirty, type MarkCeoDirtyResult } from '../../ceo/l4/dirty.js';

export const RELATION_CHANGED_EVENT = 'mn.relation.changed';
export const MEETING_ANALYZED_EVENT = 'meeting.analyzed';
export const SCOPE_DIRTY_EVENT = 'mn.scope.dirty';

export interface MeetingAnalyzedPayload {
  workspaceId?: string | null;
  meetingId: string;
  runId?: string | null;
  mode?: string;
}

export interface RelationChangedPayload {
  workspaceId?: string | null;
  relationIds?: string[];
  meetingIds?: string[];
  /** 触发来源：stage15 / stage2 / review.confirm / review.reject / rule.* … */
  cause: string;
}

export interface PropagationResult {
  relations: number;
  refreshed: Record<string, number>;
  /** 参与 needs_review 同步的决策（按层序） */
  reviewDecisions: string[];
  needsReview: { written: number; retracted: number };
  risks: string[];
  dirtyScopes: string[];
  /** 达到层数上限，仍有更下游的决策没有处理 */
  truncated: boolean;
  /** CEO L4 dirty 标记结果（G4.3）；关闭或没有相关节点时为 undefined */
  ceoDirty?: MarkCeoDirtyResult;
}

const MAX_RELATIONS = 5000;

function maxDepthFromEnv(): number {
  const n = Number(process.env.MN_L3_PROPAGATE_MAX_DEPTH);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3;
}

function uniq(xs: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of xs) {
    if (!x) continue;
    const s = String(x);
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

const SQL_LOAD = `/* l3:load-relations */
SELECT id, workspace_id, src_type, src_id::text AS src_id, dst_type, dst_id::text AS dst_id,
       rel, layer, meeting_id::text AS meeting_id, status
  FROM mn_relations
 WHERE id = ANY($1::uuid[]) OR meeting_id = ANY($2::uuid[])
 LIMIT ${MAX_RELATIONS}`;

const SQL_UNDERPINNED = `/* l3:underpinned */
SELECT DISTINCT x.decision_id FROM (
  SELECT r.dst_id::text AS decision_id
    FROM mn_relations r
   WHERE r.rel = 'underpins' AND r.status = 'active'
     AND r.src_type = 'mn.assumption' AND r.src_id = ANY($1::uuid[]) AND r.dst_type = 'mn.decision'
  UNION
  SELECT unnest(a.underpins_decision_ids)::text
    FROM mn_assumptions a
   WHERE a.id = ANY($1::uuid[]) AND a.node_status = 'active'
) x`;

const SQL_DEPENDENTS = `/* l3:dependents */
SELECT DISTINCT x.decision_id FROM (
  SELECT r.src_id::text AS decision_id
    FROM mn_relations r
   WHERE r.rel = 'based_on' AND r.status = 'active'
     AND r.src_type = 'mn.decision' AND r.dst_type = 'mn.decision' AND r.dst_id = ANY($1::uuid[])
  UNION
  SELECT d.id::text
    FROM mn_decisions d
   WHERE d.node_status = 'active' AND d.based_on_ids && $1::uuid[]
) x`;

// 决策的 needs_review 原因（每个原因一行）
const SQL_CAUSES = `/* l3:review-causes */
SELECT d.id::text AS decision_id, d.workspace_id::text AS workspace_id, c.cause_type, c.cause_id::text AS cause_id, c.reason
  FROM mn_decisions d
  CROSS JOIN LATERAL (
    SELECT 'mn.assumption'::text AS cause_type, a.id AS cause_id, 'assumption_falsified'::text AS reason
      FROM mn_assumptions a
     WHERE a.node_status = 'active' AND a.verification_state = 'falsified'
       AND (d.id = ANY(a.underpins_decision_ids)
            OR EXISTS (SELECT 1 FROM mn_relations r
                        WHERE r.rel = 'underpins' AND r.status = 'active'
                          AND r.src_type = 'mn.assumption' AND r.src_id = a.id
                          AND r.dst_type = 'mn.decision' AND r.dst_id = d.id))
    UNION
    SELECT 'mn.decision', b.id,
           CASE WHEN b.is_current = FALSE THEN 'dependency_superseded' ELSE 'dependency_needs_review' END
      FROM mn_decisions b
     WHERE b.node_status = 'active' AND b.id <> d.id
       AND (b.id = ANY(d.based_on_ids)
            OR EXISTS (SELECT 1 FROM mn_relations r
                        WHERE r.rel = 'based_on' AND r.status = 'active'
                          AND r.src_type = 'mn.decision' AND r.src_id = d.id
                          AND r.dst_type = 'mn.decision' AND r.dst_id = b.id))
       AND (b.is_current = FALSE
            OR EXISTS (SELECT 1 FROM mn_relations n
                        WHERE n.rel = 'needs_review' AND n.status = 'active'
                          AND n.dst_type = 'mn.decision' AND n.dst_id = b.id))
  ) c
 WHERE d.id = ANY($1::uuid[]) AND d.node_status = 'active' AND d.workspace_id IS NOT NULL`;

const SQL_EXISTING = `/* l3:existing-review */
SELECT id::text AS id, src_type, src_id::text AS src_id, dst_id::text AS dst_id
  FROM mn_relations
 WHERE rel = 'needs_review' AND layer = 'L3' AND created_by = 'rule'
   AND dst_type = 'mn.decision' AND dst_id = ANY($1::uuid[])
   AND status IN ('active','proposed')`;

const SQL_RETRACT = `/* l3:retract-review */
UPDATE mn_relations SET status = 'retracted', updated_at = NOW()
 WHERE id = ANY($1::uuid[]) AND created_by = 'rule'`;

const SQL_THREAT_RISKS = `/* l3:threat-risks */
SELECT DISTINCT r.src_id::text AS risk_id
  FROM mn_relations r
 WHERE r.src_type = 'mn.risk' AND r.status = 'active' AND r.rel IN ('threatens','inverse_of')
   AND ((r.dst_type = 'mn.decision' AND r.dst_id = ANY($1::uuid[]))
     OR (r.dst_type = 'mn.assumption' AND r.dst_id = ANY($2::uuid[])))`;

const SQL_NODE_MEETINGS = `/* l3:node-meetings */
SELECT meeting_id::text AS mid, scope_id::text AS sid FROM mn_decisions WHERE id = ANY($1::uuid[])
UNION ALL SELECT meeting_id::text, scope_id::text FROM mn_assumptions WHERE id = ANY($2::uuid[])
UNION ALL SELECT meeting_id::text, NULL FROM mn_commitments WHERE id = ANY($3::uuid[])
UNION ALL SELECT first_raised_meeting_id::text, scope_id::text FROM mn_open_questions WHERE id = ANY($4::uuid[])
UNION ALL SELECT last_raised_meeting_id::text, NULL FROM mn_open_questions WHERE id = ANY($4::uuid[])
UNION ALL SELECT metadata->>'firstRaisedMeetingId', scope_id::text FROM mn_risks WHERE id = ANY($5::uuid[])
UNION ALL SELECT unnest(linked_meeting_ids)::text, NULL FROM mn_judgments WHERE id = ANY($6::uuid[])
UNION ALL SELECT meeting_id::text, NULL FROM mn_counterfactuals WHERE id = ANY($7::uuid[])`;

const SQL_MARK_DIRTY = `/* l3:mark-dirty */
UPDATE mn_scopes s
   SET dirty_at = NOW(), dirty_reason = $3
 WHERE s.id = ANY($2::uuid[])
    OR s.id IN (SELECT sm.scope_id FROM mn_scope_members sm WHERE sm.meeting_id::text = ANY($1::text[]))
RETURNING s.id::text AS id`;

const NODE_MEETING_TYPES = [
  'mn.decision', 'mn.assumption', 'mn.commitment', 'mn.question', 'mn.risk', 'mn.judgment', 'mn.counterfactual',
];

/** 同步一层决策的 needs_review 规则边 */
async function syncNeedsReview(
  db: DatabaseAdapter,
  decisionIds: string[],
  depth: number,
  cause: string,
): Promise<{ written: number; retracted: number }> {
  const causes = (await db.query(SQL_CAUSES, [decisionIds])).rows ?? [];
  const existing = (await db.query(SQL_EXISTING, [decisionIds])).rows ?? [];
  const desired = new Set<string>();
  let written = 0;
  for (const c of causes as Array<{ decision_id: string; workspace_id: string; cause_type: string; cause_id: string; reason: string }>) {
    if (!c.workspace_id || !c.cause_id) continue;
    const key = `${c.cause_type}|${c.cause_id}|${c.decision_id}`;
    if (desired.has(key)) continue;
    desired.add(key);
    await upsertRelation(db, {
      workspaceId: c.workspace_id,
      srcType: c.cause_type,
      srcId: c.cause_id,
      dstType: 'mn.decision',
      dstId: c.decision_id,
      rel: 'needs_review',
      layer: 'L3',
      meetingId: null,
      attrs: { reason: c.reason, depth, cause },
      createdBy: 'rule',
      status: 'active',
      promptVersion: 'l3.propagation@v1',
    });
    written += 1;
  }
  const stale = (existing as Array<{ id: string; src_type: string; src_id: string; dst_id: string }>)
    .filter((e) => !desired.has(`${e.src_type}|${e.src_id}|${e.dst_id}`))
    .map((e) => e.id);
  let retracted = 0;
  if (stale.length > 0) {
    const r = await db.query(SQL_RETRACT, [stale]);
    retracted = Number((r as { rowCount?: number }).rowCount ?? stale.length);
  }
  return { written, retracted };
}

export async function propagateRelationChange(
  db: DatabaseAdapter,
  payload: RelationChangedPayload,
  opts: { maxDepth?: number } = {},
): Promise<PropagationResult> {
  const out: PropagationResult = {
    relations: 0,
    refreshed: {},
    reviewDecisions: [],
    needsReview: { written: 0, retracted: 0 },
    risks: [],
    dirtyScopes: [],
    truncated: false,
  };
  const relationIds = uniq(payload.relationIds ?? []);
  const meetingIds = uniq(payload.meetingIds ?? []);
  if (relationIds.length === 0 && meetingIds.length === 0) return out;

  // 1. 变化的边
  const rels = ((await db.query(SQL_LOAD, [relationIds, meetingIds])).rows ?? []) as Array<{
    src_type: string; src_id: string; dst_type: string; dst_id: string; meeting_id: string | null;
  }>;
  out.relations = rels.length;
  if (rels.length === 0) return out;

  // 2. 两端节点的派生字段
  const seeds = affectedNodesFromRelations(rels);
  out.refreshed = await refreshDerived(db, seeds);

  // 3. needs_review 逐层传播
  const maxDepth = opts.maxDepth ?? maxDepthFromEnv();
  const seedAssumptions = seeds.filter((n) => n.type === 'mn.assumption').map((n) => n.id);
  const seedDecisions = seeds.filter((n) => n.type === 'mn.decision').map((n) => n.id);
  const underpinned = seedAssumptions.length
    ? ((await db.query(SQL_UNDERPINNED, [seedAssumptions])).rows ?? []).map((r: any) => String(r.decision_id))
    : [];
  const visited = new Set<string>();
  let frontier = uniq([...seedDecisions, ...underpinned]);
  let depth = 1;
  while (frontier.length > 0) {
    if (depth > maxDepth) {
      out.truncated = true;
      break;
    }
    for (const id of frontier) visited.add(id);
    out.reviewDecisions.push(...frontier);
    const r = await syncNeedsReview(db, frontier, depth, payload.cause);
    out.needsReview.written += r.written;
    out.needsReview.retracted += r.retracted;
    const deps = ((await db.query(SQL_DEPENDENTS, [frontier])).rows ?? []).map((x: any) => String(x.decision_id));
    frontier = uniq(deps).filter((id) => !visited.has(id));
    depth += 1;
  }

  // 4. 风险热度
  if (out.reviewDecisions.length > 0 || seedAssumptions.length > 0) {
    const risks = ((await db.query(SQL_THREAT_RISKS, [out.reviewDecisions, seedAssumptions])).rows ?? []).map(
      (x: any) => String(x.risk_id),
    );
    out.risks = uniq(risks);
    if (out.risks.length > 0) {
      const r = await refreshDerived(db, out.risks.map((id) => ({ type: 'mn.risk', id })));
      out.refreshed['mn.risk'] = (out.refreshed['mn.risk'] ?? 0) + (r['mn.risk'] ?? 0);
    }
  }

  // 5. dirty
  const nodes: NodeRef[] = [
    ...seeds,
    ...out.reviewDecisions.map((id) => ({ type: 'mn.decision', id })),
    ...out.risks.map((id) => ({ type: 'mn.risk', id })),
  ];
  const idsOf = (t: string) => uniq(nodes.filter((n) => n.type === t).map((n) => n.id));
  const meetingSet: Array<string | null> = [
    ...rels.map((r) => r.meeting_id),
    ...idsOf('mn.meeting'),
  ];
  const scopeSet: Array<string | null> = [];
  if (NODE_MEETING_TYPES.some((t) => idsOf(t).length > 0)) {
    const rows = ((await db.query(SQL_NODE_MEETINGS, NODE_MEETING_TYPES.map(idsOf))).rows ?? []) as Array<{
      mid: string | null; sid: string | null;
    }>;
    for (const r of rows) {
      meetingSet.push(r.mid);
      scopeSet.push(r.sid);
    }
  }
  const dirtyMeetings = uniq(meetingSet);
  const dirtyScopeIds = uniq(scopeSet);
  if (dirtyMeetings.length > 0 || dirtyScopeIds.length > 0) {
    const res = await db.query(SQL_MARK_DIRTY, [dirtyMeetings, dirtyScopeIds, `relation.changed:${payload.cause}`]);
    out.dirtyScopes = uniq((res.rows ?? []).map((r: any) => r.id));
  }

  // 6. CEO L4 dirty
  if (process.env.MN_L3_CEO_DIRTY !== '0') {
    const nodeTypes = uniq([
      ...rels.flatMap((r) => [r.src_type, r.dst_type]),
      ...nodes.map((n) => n.type),
    ]);
    try {
      const res = await markCeoL4Dirty(db, {
        workspaceId: payload.workspaceId ?? null,
        scopeIds: uniq([...out.dirtyScopes, ...dirtyScopeIds]),
        nodeTypes,
        cause: payload.cause,
      });
      if (res.axes.length > 0) out.ceoDirty = res;
    } catch (e) {
      out.ceoDirty = { rooms: [], axes: [], rows: 0, error: (e as Error).message };
    }
  }
  return out;
}

/** 发出 relation.changed；没有 eventBus 或载荷为空时什么都不做，发布失败只记日志 */
export async function emitRelationChanged(
  deps: { eventBus?: EventBusAdapter | null } | null | undefined,
  payload: RelationChangedPayload,
): Promise<void> {
  const bus = deps?.eventBus;
  if (!bus) return;
  if ((payload.relationIds?.length ?? 0) === 0 && (payload.meetingIds?.length ?? 0) === 0) return;
  try {
    await bus.publish(RELATION_CHANGED_EVENT, payload);
  } catch (e) {
    console.warn('[l3/propagation] relation.changed 发布失败:', (e as Error).message);
  }
}

/** 发出 meeting.analyzed（经 OutboxEventBus 跨进程投递）；无 eventBus 时跳过 */
export async function emitMeetingAnalyzed(
  deps: { eventBus?: EventBusAdapter | null } | null | undefined,
  payload: MeetingAnalyzedPayload,
): Promise<void> {
  const bus = deps?.eventBus;
  if (!bus || !payload.meetingId) return;
  try {
    await bus.publish(MEETING_ANALYZED_EVENT, payload);
  } catch (e) {
    console.warn('[l3/propagation] meeting.analyzed 发布失败:', (e as Error).message);
  }
}

const registered = new WeakSet<object>();
/** 同一 workspace 的传播串行（运行时叠加 pg_advisory_xact_lock 跨进程互斥） */
export const propagationLock = new WorkspaceLock({
  lockPrefix: 'mn:l3:',
  pool: () =>
    process.env.VITEST === 'true' || process.env.MN_ADVISORY_LOCK === '0'
      ? null
      : createPool(),
});

/** 在 eventBus 上订阅 relation.changed（每个 eventBus 只注册一次） */
export function registerRelationPropagation(deps: { db: DatabaseAdapter; eventBus: EventBusAdapter }): void {
  const bus = deps.eventBus;
  if (!bus || registered.has(bus)) return;
  registered.add(bus);
  bus.subscribe(RELATION_CHANGED_EVENT, async (payload: RelationChangedPayload) => {
    if (process.env.MN_L3_PROPAGATION === '0' || !payload) return;
    const key = `l3:${payload.workspaceId ?? 'global'}`;
    try {
      const res = await propagationLock.run(key, Date.now(), () => propagateRelationChange(deps.db, payload));
      if (res.dirtyScopes.length > 0) {
        await bus.publish(SCOPE_DIRTY_EVENT, {
          workspaceId: payload.workspaceId ?? null,
          scopeIds: res.dirtyScopes,
          cause: payload.cause,
        });
      }
    } catch (e) {
      console.error('[l3/propagation] 传播失败:', (e as Error).message);
    }
  });
}

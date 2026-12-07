// api/src/modules/ceo/l4/subscriber.ts
// CEO L4 dirty 事件订阅者（ADR-006 P0.6 解环）
// 消费 mn.relation.changed 事件并调用 markCeoL4Dirty，App 1（meeting-notes）不再直接 import CEO。

import { markCeoL4Dirty, type MarkCeoDirtyResult } from './dirty.js';
import { markDependentCeoL4Dirty } from './incremental.js';
import type { DatabaseAdapter, CeoEventBusAdapter } from '../types.js';

export const CEO_RELATION_CHANGED_EVENT = 'mn.relation.changed';

export interface CeoRelationChangedEvent {
  workspaceId?: string | null;
  relationIds?: string[];
  meetingIds?: string[];
  /** 可选预计算字段（测试或上游事件可直接携带） */
  scopeIds?: string[];
  nodeTypes?: string[];
  changedIds?: string[];
  retractedIds?: string[];
  cause?: string;
}

function uniq(xs: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of xs) {
    if (!x) continue;
    const s = String(x).trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

const SQL_LOAD_RELATIONS = `/* ceo:l4-sub-load-relations */
SELECT id::text AS id, workspace_id::text AS workspace_id, src_type, src_id::text AS src_id,
       dst_type, dst_id::text AS dst_id, meeting_id::text AS meeting_id, status
  FROM mn_relations
 WHERE id = ANY($1::uuid[]) OR meeting_id = ANY($2::uuid[])
 LIMIT 5000`;

const SQL_LOAD_SCOPES = `/* ceo:l4-sub-load-scopes */
SELECT DISTINCT scope_id::text AS scope_id
  FROM mn_scope_members
 WHERE meeting_id = ANY($1::uuid[])`;

/**
 * 响应 mn.relation.changed 事件，按受影响的节点类型与 dependsOnIds 标记 ceo_l4_dirty。
 */
export async function handleRelationChangedForCeo(
  db: DatabaseAdapter,
  payload: CeoRelationChangedEvent,
): Promise<MarkCeoDirtyResult | null> {
  if (process.env.MN_L3_CEO_DIRTY === '0' || !payload) return null;

  const relationIds = uniq(payload.relationIds ?? []);
  const meetingIds = uniq(payload.meetingIds ?? []);
  let nodeTypes = uniq(payload.nodeTypes ?? []);
  let scopeIds = uniq(payload.scopeIds ?? []);
  let changedIds = uniq(payload.changedIds ?? []);
  let retractedIds = uniq(payload.retractedIds ?? []);
  let workspaceId = payload.workspaceId ?? null;

  if (nodeTypes.length === 0 && (relationIds.length > 0 || meetingIds.length > 0)) {
    const relRes = await db.query(SQL_LOAD_RELATIONS, [relationIds, meetingIds]);
    const rels = (relRes.rows ?? []) as Array<{
      id?: string | null;
      workspace_id?: string | null;
      src_type?: string | null;
      src_id?: string | null;
      dst_type?: string | null;
      dst_id?: string | null;
      meeting_id?: string | null;
      status?: string | null;
    }>;
    if (!workspaceId) {
      workspaceId = rels.find((r) => r.workspace_id)?.workspace_id ?? null;
    }
    nodeTypes = uniq(rels.flatMap((r) => [r.src_type, r.dst_type]));
    changedIds = uniq([...changedIds, ...rels.flatMap((r) => [r.id, r.src_id, r.dst_id])]);
    retractedIds = uniq([
      ...retractedIds,
      ...rels
        .filter((r) => r.status === 'retracted' || r.status === 'rejected')
        .flatMap((r) => [r.id, r.src_id, r.dst_id]),
    ]);
    const allMeetings = uniq([...meetingIds, ...rels.map((r) => r.meeting_id)]);
    if (scopeIds.length === 0 && allMeetings.length > 0) {
      const scRes = await db.query(SQL_LOAD_SCOPES, [allMeetings]);
      scopeIds = uniq((scRes.rows ?? []).map((r: any) => r.scope_id));
    }
  }

  // P1.5: 精准按 depends_on_ids 传播失效与「依据已变化」标记
  if (changedIds.length > 0 || retractedIds.length > 0) {
    await markDependentCeoL4Dirty(db, {
      workspaceId,
      changedIds,
      retractedIds,
      cause: payload.cause ?? 'relation.changed',
    });
  }

  if (nodeTypes.length === 0) return null;

  try {
    return await markCeoL4Dirty(db, {
      workspaceId,
      scopeIds,
      nodeTypes,
      cause: payload.cause ?? 'relation.changed',
    });
  } catch (e) {
    return { rooms: [], axes: [], rows: 0, error: (e as Error).message };
  }
}

const registeredBuses = new WeakSet<object>();

/** 在 eventBus 上注册 CEO L4 dirty 订阅（每个 eventBus 只注册一次） */
export function registerCeoRelationDirtySubscriber(deps: {
  db: DatabaseAdapter;
  eventBus?: CeoEventBusAdapter | null;
}): void {
  const bus = deps.eventBus;
  if (!bus || registeredBuses.has(bus)) return;
  registeredBuses.add(bus);

  bus.subscribe(CEO_RELATION_CHANGED_EVENT, async (payload: CeoRelationChangedEvent) => {
    const res = await handleRelationChangedForCeo(deps.db, payload);
    if (res?.error) {
      console.warn('[ceo/l4/subscriber] markCeoL4Dirty 失败（忽略不影响主链路）:', res.error);
    }
  });
}

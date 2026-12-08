// CEO L4 dirty（ADR-005 §7.3 relation.changed → 标记 CEO 房间 dirty / §9.2 / G4.3）
//
// CEO 的命名生成项（compass-* / boardroom-* / situation-* / balcony-prompt / war-room-* /
// ceo-decisions-capture / panorama-aggregate）是 L4：输入来自 L3 视图。L3 变了，
// 对应的生成项就过期了 —— 这里记录"哪个 scope 的哪个生成项需要重新生成"，不自动重跑
// （§8：L4 叙事重新生成属于「一键 / 手动」档位，成本高，由用户或调度决定）。
//
// 存储：ceo_l4_dirty（CEO 迁移 011），一行 = (workspace, scope, axis)，scope 为 NULL 表示
// workspace 级（无 scope 运行的生成项）。dirty_at > cleared_at（或从未清过）即为 dirty。
//
// 写：l3/propagation.ts 在 relation.changed 传播结束时调用 markCeoL4Dirty（MN_L3_CEO_DIRTY=0 关闭）。
// 清：runHandlers.handleCeoRun 在生成项成功后调用 clearCeoL4Dirty —— 只清开跑之前标的，
//     跑的过程中新标的 dirty 保留。
// 读：GET /api/v1/ceo/l4/dirty（router.ts）。

import { PROMPTS } from '../prompts/index.js';

interface DbHandle {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

export type CeoRoom = 'compass' | 'boardroom' | 'tower' | 'war-room' | 'situation' | 'balcony' | 'panorama';

/** L3 节点类型 → 受影响的 CEO 房间（§9.2 表） */
export const NODE_TYPE_ROOMS: Record<string, CeoRoom[]> = {
  'mn.commitment':     ['tower', 'boardroom', 'balcony'],
  'mn.decision':       ['compass', 'boardroom', 'war-room'],
  'mn.assumption':     ['compass'],
  'mn.question':       ['boardroom'],
  'mn.risk':           ['situation'],
  'mn.judgment':       ['war-room', 'compass'],
  'mn.counterfactual': ['compass'],
  'mn.tension':        ['war-room'],
  'content.entity':    ['situation'],
  'ce.entity':         ['situation'],
};

/** 房间级之外的生成项（不在 PROMPTS 里） */
const EXTRA_AXES: Record<string, CeoRoom> = {
  'panorama-aggregate': 'panorama',
  'planning-daily-weekly': 'tower',
  'compass-say-do': 'compass',
  'situation-blindspot': 'situation',
  'tower-delay-shape': 'tower',
  'war-room-premortem': 'war-room',
  'boardroom-consistency': 'boardroom',
  'balcony-three-questions': 'balcony',
};

export function roomsForNodeTypes(types: Iterable<string>): CeoRoom[] {
  const out = new Set<CeoRoom>();
  for (const t of types) for (const r of NODE_TYPE_ROOMS[t] ?? []) out.add(r);
  if (out.size > 0) out.add('panorama'); // 全景棱镜读所有房间
  return [...out];
}

/** 生成项 → 房间（PromptDef.prism；war-room 统一成 'war-room'） */
export function roomOfAxis(axis: string): CeoRoom | null {
  if (EXTRA_AXES[axis]) return EXTRA_AXES[axis];
  const def = PROMPTS[axis];
  return def ? (def.prism as CeoRoom) : null;
}

export function axesForRooms(rooms: Iterable<CeoRoom>): string[] {
  const set = new Set(rooms);
  const axes = [...Object.keys(PROMPTS), ...Object.keys(EXTRA_AXES)];
  return axes.filter((a) => {
    const r = roomOfAxis(a);
    return r != null && set.has(r);
  });
}

export function axesForNodeTypes(types: Iterable<string>): string[] {
  return axesForRooms(roomsForNodeTypes(types));
}

export interface MarkCeoDirtyArgs {
  workspaceId: string | null;
  scopeIds: string[];
  nodeTypes: Iterable<string>;
  cause: string;
}

export interface MarkCeoDirtyResult {
  rooms: CeoRoom[];
  axes: string[];
  rows: number;
  error?: string;
}

const ZERO = '00000000-0000-0000-0000-000000000000';

/** 一条 upsert：scope 列表（含 NULL = workspace 级）× 生成项 */
export async function markCeoL4Dirty(db: DbHandle, args: MarkCeoDirtyArgs): Promise<MarkCeoDirtyResult> {
  const rooms = roomsForNodeTypes(args.nodeTypes);
  const axes = axesForRooms(rooms);
  if (axes.length === 0) return { rooms, axes, rows: 0 };
  const scopes: Array<string | null> = [null, ...[...new Set(args.scopeIds.filter(Boolean))]];
  const res = await db.query(
    `/* ceo:l4-mark-dirty */
     INSERT INTO ceo_l4_dirty (workspace_id, scope_id, axis, room, dirty_at, reason, mark_count)
     SELECT $1::uuid, s.scope_id, a.axis, a.room, NOW(), $5, 1
       FROM unnest($2::uuid[]) AS s(scope_id)
      CROSS JOIN unnest($3::text[], $4::text[]) AS a(axis, room)
     ON CONFLICT ((COALESCE(workspace_id, '${ZERO}'::uuid)), (COALESCE(scope_id, '${ZERO}'::uuid)), axis)
     DO UPDATE SET dirty_at = NOW(), reason = EXCLUDED.reason,
                   mark_count = ceo_l4_dirty.mark_count + 1`,
    [args.workspaceId, scopes, axes, axes.map((a) => roomOfAxis(a) ?? 'panorama'), `relation.changed:${args.cause}`],
  );
  return { rooms, axes, rows: Number(res.rowCount ?? 0) };
}

/** 生成项成功后：清掉开跑之前标的 dirty（startedAt 之后新标的保留） */
export async function clearCeoL4Dirty(
  db: DbHandle,
  args: { workspaceId: string | null; scopeId: string | null; axis: string; runId: string; startedAt: Date },
): Promise<number> {
  const res = await db.query(
    `/* ceo:l4-clear-dirty */
     UPDATE ceo_l4_dirty
        SET cleared_at = NOW(), cleared_run_id = $4::uuid
      WHERE COALESCE(workspace_id, '${ZERO}'::uuid) = COALESCE($1::uuid, '${ZERO}'::uuid)
        AND COALESCE(scope_id, '${ZERO}'::uuid) = COALESCE($2::uuid, '${ZERO}'::uuid)
        AND axis = $3
        AND (cleared_at IS NULL OR dirty_at > cleared_at)
        AND dirty_at <= $5::timestamptz`,
    [args.workspaceId, args.scopeId, args.axis, args.runId, args.startedAt.toISOString()],
  );
  return Number(res.rowCount ?? 0);
}

export interface CeoL4DirtyRow {
  scopeId: string | null;
  axis: string;
  room: string;
  dirtyAt: string;
  reason: string | null;
  markCount: number;
}

/** 当前 dirty 的生成项；给 scopeId 时同时返回该 scope 与 workspace 级的行 */
export async function listCeoL4Dirty(
  db: DbHandle,
  args: { workspaceId: string | null; scopeId?: string | null },
): Promise<CeoL4DirtyRow[]> {
  const res = await db.query(
    `/* ceo:l4-list-dirty */
     SELECT scope_id::text AS scope_id, axis, room, dirty_at, reason, mark_count
       FROM ceo_l4_dirty
      WHERE (cleared_at IS NULL OR dirty_at > cleared_at)
        AND ($1::uuid IS NULL OR workspace_id = $1::uuid)
        AND ($2::uuid IS NULL OR scope_id IS NULL OR scope_id = $2::uuid)
      ORDER BY room, axis, scope_id NULLS FIRST`,
    [args.workspaceId, args.scopeId ?? null],
  );
  return (res.rows ?? []).map((r: any) => ({
    scopeId: r.scope_id ?? null,
    axis: String(r.axis),
    room: String(r.room),
    dirtyAt: r.dirty_at ? new Date(r.dirty_at).toISOString() : '',
    reason: r.reason ?? null,
    markCount: Number(r.mark_count ?? 1),
  }));
}

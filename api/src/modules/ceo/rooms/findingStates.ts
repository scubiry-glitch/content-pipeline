// CEO finding 用户状态：知道了 / 暂时别提（审计 §12 G-F2 / D-F2）
//
// - acked（知道了）：一直有效。同一件事（同一 finding_key）不再计入首页 high、不参与推荐。
// - snoozed（暂时别提）：到 snooze_until 为止，默认 14 天。
// - 主体集合变化 → finding_key 变化 → 旧状态自然不再命中（不需要额外的"自动解除"逻辑）。
// 写入严格按工作区（不放行空工作区、不含共享工作区），与 Boardroom P0-G2 的写路径口径一致。

import { findingKey, payloadFindings } from '../shared/findingKey.js';

interface Db { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }

export const SNOOZE_DAYS = 14;
export const FINDING_ROOMS = ['compass', 'boardroom', 'tower', 'war-room', 'situation', 'balcony'] as const;
export type FindingRoom = (typeof FINDING_ROOMS)[number];
export type FindingUserState = 'acked' | 'snoozed';

export interface FindingStateRow {
  findingKey: string;
  room: string;
  state: FindingUserState;
  snoozeUntil: string | null;
}

export function isMuted(s: Pick<FindingStateRow, 'state' | 'snoozeUntil'>, now: Date = new Date()): boolean {
  if (s.state === 'acked') return true;
  return s.state === 'snoozed' && s.snoozeUntil != null && Date.parse(s.snoozeUntil) > now.getTime();
}

/** 给结果 payload 的每条 finding / observation 补上 key（浅拷贝，不改原对象）。供前端挂"知道了 / 别再提"。 */
export function withFindingKeys<T>(room: string, payload: T): T {
  if (!payload || typeof payload !== 'object') return payload;
  const p = payload as Record<string, unknown>;
  const field = Array.isArray(p.findings) ? 'findings' : Array.isArray(p.observations) ? 'observations' : null;
  if (!field) return payload;
  const list = payloadFindings(p).map((f) => ({ ...(f ?? {}), key: findingKey(room, f) }));
  return { ...p, [field]: list } as T;
}

const KEY_RE = /^[0-9a-f]{16}$/;

export function parseFindingStateInput(
  key: string,
  body: unknown,
): { key: string; room: FindingRoom; state: FindingUserState | 'clear' } {
  const b = (body ?? {}) as { room?: unknown; state?: unknown };
  if (!KEY_RE.test(key)) throw new Error('INVALID_FINDING_KEY');
  if (!FINDING_ROOMS.includes(b.room as FindingRoom)) throw new Error('INVALID_ROOM');
  if (b.state !== 'acked' && b.state !== 'snoozed' && b.state !== 'clear') throw new Error('INVALID_STATE');
  return { key, room: b.room as FindingRoom, state: b.state };
}

export async function setFindingState(
  db: Db,
  workspaceId: string,
  input: { key: string; room: string; state: FindingUserState | 'clear' },
  now: Date = new Date(),
): Promise<FindingStateRow | null> {
  if (input.state === 'clear') {
    await db.query(
      `DELETE FROM ceo_finding_states WHERE workspace_id = $1::uuid AND finding_key = $2`,
      [workspaceId, input.key],
    );
    return null;
  }
  const snoozeUntil = input.state === 'snoozed'
    ? new Date(now.getTime() + SNOOZE_DAYS * 86_400_000).toISOString()
    : null;
  await db.query(
    `INSERT INTO ceo_finding_states (workspace_id, finding_key, room, state, snooze_until)
     VALUES ($1::uuid, $2, $3, $4, $5)
     ON CONFLICT (workspace_id, finding_key)
     DO UPDATE SET room = EXCLUDED.room, state = EXCLUDED.state,
                   snooze_until = EXCLUDED.snooze_until, updated_at = NOW()`,
    [workspaceId, input.key, input.room, input.state, snoozeUntil],
  );
  return { findingKey: input.key, room: input.room, state: input.state, snoozeUntil };
}

/** 仍生效的状态（acked，或 snoozed 未到期）。严格按工作区。 */
export async function listFindingStates(
  db: Db,
  workspaceId: string,
  opts: { room?: string; now?: Date } = {},
): Promise<FindingStateRow[]> {
  const now = (opts.now ?? new Date()).toISOString();
  const params: unknown[] = [workspaceId, now];
  let roomClause = '';
  if (opts.room) {
    params.push(opts.room);
    roomClause = ' AND room = $3';
  }
  const r = await db.query(
    `SELECT finding_key, room, state, snooze_until
       FROM ceo_finding_states
      WHERE workspace_id = $1::uuid AND (state = 'acked' OR snooze_until > $2::timestamptz)${roomClause}`,
    params,
  );
  return r.rows.map((x) => ({
    findingKey: String(x.finding_key),
    room: String(x.room),
    state: x.state as FindingUserState,
    snoozeUntil: x.snooze_until ? new Date(x.snooze_until).toISOString() : null,
  }));
}

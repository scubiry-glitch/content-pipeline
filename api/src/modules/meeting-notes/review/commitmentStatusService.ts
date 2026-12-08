// review/commitmentStatusService.ts — 承诺状态人工更新（规划台"承诺清理"入口）
//
// mn_commitments.state 是派生字段：由 derivedRefresher 依据 mn_relations 上的
// progresses / completes / cancels / slipped 边计算。直接 UPDATE state 会在下次刷新时被覆盖，
// 所以人工状态写成 created_by='human' 的边（LLM / 规则永不覆盖 human 边），再刷新派生字段。
//
// 状态 → 边：
//   done      → completes (L2)
//   cancelled → cancels   (L2)
//   on_track  → progresses (L2)，可带 newDue（延期）；同时撤回现有的 slipped 标记
//   slipped   → progresses (L2) + slipped (L3)
// 同一承诺的人工边只保留本次选择，其余人工状态边标 retracted。
// 单写者：本服务属于 meeting-notes 模块（mn_* 表唯一写入方），CEO 规划台经 /api/v1 调用。

import type { DatabaseAdapter } from '../types.js';
import { upsertRelation } from '../relations/relationStore.js';
import { refreshDerived } from '../l3/derivedRefresher.js';

export type CommitmentManualStatus = 'done' | 'cancelled' | 'on_track' | 'slipped';
export const COMMITMENT_MANUAL_STATUSES: CommitmentManualStatus[] = ['done', 'cancelled', 'on_track', 'slipped'];

/** 人工状态边的来源类型（src_id = 承诺自身 id） */
export const HUMAN_STATUS_SRC_TYPE = 'human.review';
const STATUS_RELS = ['progresses', 'completes', 'cancels', 'slipped'];

export class CommitmentStatusError extends Error {
  constructor(public code: 'NOT_FOUND' | 'WS_MISMATCH' | 'INVALID_STATUS' | 'INVALID_DUE', message: string) {
    super(message);
    this.name = 'CommitmentStatusError';
  }
}

export interface SetCommitmentStatusInput {
  status: CommitmentManualStatus;
  /** YYYY-MM-DD 或 ISO；仅 on_track / slipped 时生效 */
  newDue?: string | null;
  note?: string | null;
}

export interface SetCommitmentStatusResult {
  id: string;
  state: string;
  dueAt: string | null;
  progress: number | null;
}

export async function setCommitmentStatus(
  db: DatabaseAdapter,
  commitmentId: string,
  input: SetCommitmentStatusInput,
  opts: { workspaceId?: string | null; actor?: string | null } = {},
): Promise<SetCommitmentStatusResult> {
  if (!COMMITMENT_MANUAL_STATUSES.includes(input?.status)) {
    throw new CommitmentStatusError('INVALID_STATUS', `status 必须是 ${COMMITMENT_MANUAL_STATUSES.join(' / ')}`);
  }
  let newDue: string | null = null;
  if (input.newDue) {
    const t = Date.parse(input.newDue);
    if (Number.isNaN(t)) throw new CommitmentStatusError('INVALID_DUE', `无法解析截止日 ${input.newDue}`);
    newDue = /^\d{4}-\d{2}-\d{2}$/.test(input.newDue) ? input.newDue : new Date(t).toISOString();
  }

  const cRes = await db.query(
    `SELECT id::text AS id, workspace_id::text AS workspace_id, meeting_id::text AS meeting_id, state
       FROM mn_commitments
      WHERE id = $1::uuid AND node_status = 'active'
      LIMIT 1`,
    [commitmentId],
  );
  const c = cRes.rows?.[0];
  if (!c) throw new CommitmentStatusError('NOT_FOUND', `commitment ${commitmentId} not found`);
  if (opts.workspaceId && c.workspace_id && String(c.workspace_id) !== opts.workspaceId) {
    throw new CommitmentStatusError('WS_MISMATCH', 'commitment 不属于当前 workspace');
  }

  const keep =
    input.status === 'done' ? ['completes']
    : input.status === 'cancelled' ? ['cancels']
    : input.status === 'slipped' ? ['progresses', 'slipped']
    : ['progresses'];

  // 1. 撤回本承诺上其它人工状态边
  await db.query(
    `UPDATE mn_relations
        SET status = 'retracted', updated_at = NOW()
      WHERE src_type = $1 AND src_id = $2::uuid AND dst_type = 'mn.commitment' AND dst_id = $2::uuid
        AND rel = ANY($3::text[]) AND NOT (rel = ANY($4::text[])) AND status = 'active'`,
    [HUMAN_STATUS_SRC_TYPE, commitmentId, STATUS_RELS, keep],
  );
  // 2. 恢复跟进（on_track）时撤回规则 / LLM 的 slipped 标记（若仍逾期，规则会重新生成）
  if (input.status === 'on_track') {
    await db.query(
      `UPDATE mn_relations
          SET status = 'retracted', updated_at = NOW()
        WHERE dst_type = 'mn.commitment' AND dst_id = $1::uuid AND rel = 'slipped'
          AND status = 'active' AND created_by <> 'human'`,
      [commitmentId],
    );
  }

  // 3. 写人工边（meeting_date = NOW()，保证是"最近一条"证据）
  const now = new Date().toISOString();
  const attrs: Record<string, unknown> = {
    manual: true,
    status: input.status,
    actor: opts.actor ?? null,
    note: input.note ? String(input.note).slice(0, 500) : null,
  };
  if (newDue && (input.status === 'on_track' || input.status === 'slipped')) attrs.new_due = newDue;
  if (keep.includes('progresses') && (c.state === 'done' || c.state === 'cancelled')) attrs.progress = '0';

  for (const rel of keep) {
    await upsertRelation(db, {
      workspaceId: String(c.workspace_id),
      srcType: HUMAN_STATUS_SRC_TYPE,
      srcId: commitmentId,
      dstType: 'mn.commitment',
      dstId: commitmentId,
      rel,
      layer: rel === 'slipped' ? 'L3' : 'L2',
      meetingId: null,
      meetingDate: now,
      attrs,
      confidence: 1,
      createdBy: 'human',
      status: 'active',
    });
  }

  // 4. 刷新派生字段
  await refreshDerived(db, [{ type: 'mn.commitment', id: commitmentId }]);

  const after = await db.query(
    `SELECT id::text AS id, state, due_at, progress FROM mn_commitments WHERE id = $1::uuid`,
    [commitmentId],
  );
  const row = after.rows?.[0] ?? {};
  return {
    id: commitmentId,
    state: String(row.state ?? ''),
    dueAt: row.due_at ? new Date(row.due_at).toISOString() : null,
    progress: row.progress == null ? null : Number(row.progress),
  };
}

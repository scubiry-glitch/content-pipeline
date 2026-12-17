// l3/commitmentTriage.ts — 承诺清理队列（规划台"承诺清理"读路径）
// 两个队列：逾期未结（due_at 已过、未完成/取消）与久无截止日（创建超 30 天、无 due）。
// 只读 v_commitment_ledger；写回走 review/commitmentStatusService（human 关系边）。

import { visibleMeeting } from '../scope/visibility.js';
import type { DatabaseAdapter } from '../types.js';

const OPEN_STATES = `('on_track','at_risk','slipped')`;
const MAX_LIMIT = 50;

export interface TriageCommitment {
  id: string;
  text: string;
  ownerName: string | null;
  dueAt: string | null;
  state: string;
  meetingId: string | null;
  overdueDays: number | null;
  createdAt: string | null;
}

export interface CommitmentTriage {
  counts: { overdue: number; noDue: number; unowned: number; openTotal: number; closed7d: number };
  overdue: TriageCommitment[];
  noDue: TriageCommitment[];
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

function toItem(r: any): TriageCommitment {
  return {
    id: String(r.id),
    text: String(r.text ?? ''),
    ownerName: r.owner_name ?? null,
    dueAt: iso(r.due_at),
    state: String(r.state ?? ''),
    meetingId: r.meeting_id ?? null,
    overdueDays: r.overdue_days == null ? null : Number(r.overdue_days),
    createdAt: iso(r.created_at),
  };
}

export async function readCommitmentTriage(
  db: Pick<DatabaseAdapter, 'query'>,
  opts: { workspaceId: string | null; scopeId?: string | null; limit?: number },
): Promise<CommitmentTriage> {
  const empty: CommitmentTriage = { counts: { overdue: 0, noDue: 0, unowned: 0, openTotal: 0, closed7d: 0 }, overdue: [], noDue: [] };
  if (!opts.workspaceId) return empty;
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(opts.limit ?? 15)));
  const scopeId = opts.scopeId && /^[0-9a-f-]{36}$/i.test(opts.scopeId) ? opts.scopeId : null;
  const base = `workspace_id = $1::uuid AND ($2::uuid IS NULL OR $2::uuid = ANY(scope_ids))
    AND (meeting_id IS NULL OR ${visibleMeeting('v_commitment_ledger.meeting_id')})
    AND EXISTS (SELECT FROM mn_commitments c WHERE c.workspace_id=$1 AND c.id=v_commitment_ledger.id
      AND c.retracted_at IS NULL AND c.confidentiality IN ('public','internal'))`;
  const params = [opts.workspaceId, scopeId];

  const [counts, overdue, noDue] = await Promise.all([
    db.query(
      `SELECT COUNT(*) FILTER (WHERE due_at < NOW() AND state IN ${OPEN_STATES})::int AS overdue,
              COUNT(*) FILTER (WHERE due_at IS NULL AND state IN ('on_track','at_risk') AND created_at < NOW() - INTERVAL '30 days')::int AS no_due,
              COUNT(*) FILTER (WHERE unowned AND state IN ${OPEN_STATES})::int AS unowned,
              COUNT(*) FILTER (WHERE state IN ${OPEN_STATES})::int AS open_total,
              COUNT(*) FILTER (WHERE state IN ('done','cancelled') AND updated_at > NOW() - INTERVAL '7 days')::int AS closed_7d
         FROM v_commitment_ledger WHERE ${base}`,
      params,
    ),
    db.query(
      `SELECT id::text, text, owner_name, due_at, state, meeting_id::text, overdue_days, created_at
         FROM v_commitment_ledger
        WHERE ${base} AND due_at < NOW() AND state IN ${OPEN_STATES}
        ORDER BY due_at DESC
        LIMIT $3`,
      [...params, limit],
    ),
    db.query(
      `SELECT id::text, text, owner_name, due_at, state, meeting_id::text, overdue_days, created_at
         FROM v_commitment_ledger
        WHERE ${base} AND due_at IS NULL AND state IN ('on_track','at_risk') AND created_at < NOW() - INTERVAL '30 days'
        ORDER BY created_at DESC
        LIMIT $3`,
      [...params, limit],
    ),
  ]);
  const c = counts.rows?.[0] ?? {};
  return {
    counts: {
      overdue: Number(c.overdue ?? 0),
      noDue: Number(c.no_due ?? 0),
      unowned: Number(c.unowned ?? 0),
      openTotal: Number(c.open_total ?? 0),
      closed7d: Number(c.closed_7d ?? 0),
    },
    overdue: (overdue.rows ?? []).map(toItem),
    noDue: (noDue.rows ?? []).map(toItem),
  };
}

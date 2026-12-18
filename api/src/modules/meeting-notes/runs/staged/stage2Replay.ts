// runs/staged/stage2Replay.ts — 补导入较早会议时的 Stage 2 重放（ADR-005 §7.2 / G2.3）
//
// 背景：Stage 2 按 workspace 串行、按 meeting_date 升序执行。如果新导入的会议 X 早于该 workspace
// 已经对齐过的会议，那么那些更晚的会议在对齐时没有看到 X 的节点。
// 做法：X 完成 Stage 2 后（仍持有 workspace 锁），找出日期晚于 X、已经对齐过、且与 X 在具体交付 / 人物 /
// 未解析原名 / 主体上有交集的会议，按日期升序逐场只重放 Stage 2（L1 不动），数量有上限
// （MN_STAGED_REPLAY_MAX，默认 5，0 = 关闭）。重放不级联。
//
// 重放所需的上下文从库里重建：转写 → Stage 0（prepareStagedInput），骨架 → 该会议 source='staged'
// 的 active 节点（loadPersistedSkeleton）。替换语义沿用 replaceRelationsForSource：
// human 边保留、rejected 边不再生成、不再成立的 llm 边撤回。

import type { DatabaseAdapter, MeetingNotesDeps } from '../../types.js';
import { exchangeTarget } from '../../../../config/meetingExchange.js';
import { visibleAsset } from '../../scope/visibility.js';
import { appendReportTargets } from './reportReplay.js';
import { NODE_SPECS } from '../nodeIdentity.js';
import { ALIGN_PROMPT_VERSION, runStage2, type Stage2Result } from './stage2.js';
import { recallCandidates, type RecallAnchor } from './stage2Recall.js';
import { prepareStagedInput } from './stagedInput.js';
import { STAGED_SOURCE, type ResolveResult } from './stage15.js';

export const DEFAULT_REPLAY_MAX = 5;

export function replayMaxFromEnv(env: Record<string, string | undefined> = process.env): number {
  const v = env.MN_STAGED_REPLAY_MAX;
  if (v == null || v === '') return DEFAULT_REPLAY_MAX;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_REPLAY_MAX;
}

// ---------- 目标 ----------

export interface ReplayTarget { meetingId: string; meetingDate: string | null }

const STAGE2_PREFIX = ALIGN_PROMPT_VERSION.split('@')[0] + '@';

export async function findReplayTargets(
  db: DatabaseAdapter,
  args: {
    workspaceId: string;
    meetingId: string;
    meetingDate: string;
    personIds: string[];
    rawNames: string[];
    entityIds: string[];
    deliveries?: string[];
    limit: number;
  },
): Promise<{ targets: ReplayTarget[]; truncated: boolean }> {
  if (args.limit <= 0) return { targets: [], truncated: false };
  const hasPeople = args.personIds.length + args.rawNames.length + args.entityIds.length > 0;
  const r = !hasPeople ? { rows: [] } : await db.query(
    `WITH aligned AS (
       SELECT DISTINCT r.scope_id::text AS meeting_id
         FROM mn_runs r
        WHERE r.workspace_id=$1 AND r.scope_kind = 'meeting'
          AND r.metadata->>'mode' = 'staged'
          AND r.metadata->'staged'->'stage2' IS NOT NULL
          AND r.metadata->'staged'->'stage2'->>'error' IS NULL
          AND r.metadata->'staged'->'stage2'->>'skipped' IS NULL
       UNION
       SELECT DISTINCT e.meeting_id::text
         FROM mn_relations e
        WHERE e.workspace_id = $1::uuid AND e.layer = 'L2' AND e.prompt_version LIKE '${STAGE2_PREFIX}%'
     )
     SELECT m.id AS meeting_id, m.meeting_date
       FROM v_mn_meeting m
       JOIN aligned a ON a.meeting_id = m.id
       JOIN assets doc ON doc.workspace_id=$1 AND doc.id=m.id AND ${visibleAsset('doc')}
      WHERE m.workspace_id = $1::uuid
        AND m.meeting_date > $2::timestamptz
        AND m.id <> $3::text
        AND (
          EXISTS (SELECT 1 FROM mn_commitments c
                   WHERE c.workspace_id=$1 AND c.meeting_id::text = m.id AND c.node_status = 'active'
                     AND (c.person_id = ANY($4::uuid[]) OR c.raw_name = ANY($5::text[])))
          OR EXISTS (SELECT 1 FROM mn_decisions d
                   WHERE d.workspace_id=$1 AND d.meeting_id::text = m.id AND d.node_status = 'active'
                     AND (d.proposer_person_id = ANY($4::uuid[]) OR d.proposer_raw_name = ANY($5::text[])))
          OR EXISTS (SELECT 1 FROM mn_open_questions q
                   WHERE q.workspace_id=$1 AND q.first_raised_meeting_id::text = m.id AND q.node_status = 'active'
                     AND (q.owner_person_id = ANY($4::uuid[]) OR q.owner_raw_name = ANY($5::text[])))
          OR EXISTS (SELECT 1 FROM mn_relations x
                   WHERE x.workspace_id=$1 AND x.meeting_id::text = m.id AND x.rel = 'about' AND x.status = 'active'
                     AND x.dst_id = ANY($6::uuid[]))
        )
      ORDER BY m.meeting_date ASC
      LIMIT $7`,
    [args.workspaceId, args.meetingDate, args.meetingId, args.personIds, args.rawNames, args.entityIds, args.limit + 1],
  );
  const rows = (r.rows ?? []).map((row: any) => ({
    meetingId: String(row.meeting_id),
    meetingDate: row.meeting_date ? new Date(row.meeting_date).toISOString() : null,
  }));
  await appendReportTargets(db, args, rows);
  const targets = rows.slice(0, args.limit).sort((a, b) =>
    (a.meetingDate ?? '').localeCompare(b.meetingDate ?? '') || a.meetingId.localeCompare(b.meetingId));

  return { targets, truncated: rows.length > args.limit };
}

// ---------- 从库里重建骨架 ----------

const anchors = (v: unknown): number[] =>
  Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];

const ref = (name: unknown, personId: unknown) =>
  name || personId ? { name: String(name ?? ''), refId: null, personId: personId ? String(personId) : null } : null;

export async function loadPersistedSkeleton(
  db: DatabaseAdapter,
  meetingId: string,
): Promise<{ resolved: Pick<ResolveResult, 'skeleton'>; ids: Record<string, { type: string; id: string }> }> {
  const where = `source = '${STAGED_SOURCE}' AND node_status = 'active'`;
  const q = async (sql: string) => (await db.query(sql, [meetingId])).rows ?? [];
  // 顺序执行：调用方可能在单连接事务里（pg Client 不支持同一连接并发查询）
  const ds = await q(`SELECT id::text AS id, title, proposer_person_id::text AS person_id, proposer_raw_name AS raw_name, anchor_turns
         FROM mn_decisions WHERE meeting_id = $1::uuid AND ${where} ORDER BY created_at, id`);
  const cs = await q(`SELECT id::text AS id, text, person_id::text AS person_id, raw_name, anchor_turns
         FROM mn_commitments WHERE meeting_id = $1::uuid AND ${where} ORDER BY created_at, id`);
  const as = await q(`SELECT id::text AS id, text, anchor_turns
         FROM mn_assumptions WHERE meeting_id = $1::uuid AND ${where} ORDER BY created_at, id`);
  const qs = await q(`SELECT id::text AS id, text, owner_person_id::text AS person_id, owner_raw_name AS raw_name, anchor_turns
         FROM mn_open_questions WHERE first_raised_meeting_id = $1::uuid AND ${where} ORDER BY created_at, id`);
  const ids: Record<string, { type: string; id: string }> = {};
  const lid = (prefix: string, i: number) => `${prefix}${String(i + 1).padStart(2, '0')}`;

  const decisions = ds.map((r: any, i: number) => {
    ids[lid('D', i)] = { type: NODE_SPECS.decisions.nodeType, id: r.id };
    return { localId: lid('D', i), title: String(r.title ?? ''), proposer: ref(r.raw_name, r.person_id), anchorTurns: anchors(r.anchor_turns) };
  });
  const commitments = cs.map((r: any, i: number) => {
    ids[lid('C', i)] = { type: NODE_SPECS.commitments.nodeType, id: r.id };
    return { localId: lid('C', i), text: String(r.text ?? ''), owner: ref(r.raw_name, r.person_id), anchorTurns: anchors(r.anchor_turns) };
  });
  const assumptions = as.map((r: any, i: number) => {
    ids[lid('A', i)] = { type: NODE_SPECS.assumptions.nodeType, id: r.id };
    return { localId: lid('A', i), text: String(r.text ?? ''), anchorTurns: anchors(r.anchor_turns) };
  });
  const openQuestions = qs.map((r: any, i: number) => {
    ids[lid('Q', i)] = { type: NODE_SPECS.open_questions.nodeType, id: r.id };
    return { localId: lid('Q', i), text: String(r.text ?? ''), owner: ref(r.raw_name, r.person_id), anchorTurns: anchors(r.anchor_turns) };
  });

  const skeleton = { decisions, commitments, assumptions, openQuestions, risks: [], claims: [], relations: [] } as any;
  return { resolved: { skeleton }, ids };
}

/** 对一场会议只重放 Stage 2（L1 不动） */
export async function replayStage2ForMeeting(
  deps: MeetingNotesDeps,
  args: { meetingId: string; runId: string | null },
): Promise<Stage2Result> {
  const { asset, stage0 } = await prepareStagedInput(deps, args.meetingId);
  const { resolved, ids } = await loadPersistedSkeleton(deps.db, args.meetingId);
  const recall = await recallCandidates(deps, { meetingId: args.meetingId, resolved, stage0 });
  return runStage2(deps, {
    meetingId: args.meetingId,
    stage0,
    resolved,
    persistedIds: ids,
    recall,
    runId: args.runId,
    title: String(asset.title ?? ''),
  });
}

// ---------- 编排 ----------

export interface ReplaySummary {
  skipped?: 'explicit-meeting-only';
  targets: number;
  replayed: Array<{ meetingId: string; edges: number; error?: string }>;
  truncated: boolean;
  error?: string;
}

export async function replayAfterBackfill(
  deps: MeetingNotesDeps | Pick<MeetingNotesDeps, 'db'>,
  args: { anchor: RecallAnchor; runId: string | null; max?: number },
  hooks: { replayOne?: (deps: any, a: { meetingId: string; runId: string | null }) => Promise<Stage2Result> } = {},
): Promise<ReplaySummary> {
  const max = args.max ?? replayMaxFromEnv();
  const out: ReplaySummary = { targets: 0, replayed: [], truncated: false };
  // A Beijing assignment approves this meeting only, never a new analysis of another transcript.
  if (exchangeTarget() === 'volcano-beijing') return { ...out, skipped: 'explicit-meeting-only' };
  if (max <= 0 || !args.anchor.workspaceId || !args.anchor.meetingDate) return out;

  const { targets, truncated } = await findReplayTargets(deps.db, {
    workspaceId: args.anchor.workspaceId,
    meetingId: args.anchor.meetingId,
    meetingDate: args.anchor.meetingDate,
    personIds: args.anchor.personIds,
    rawNames: args.anchor.rawNames,
    entityIds: args.anchor.entityIds,
    deliveries: args.anchor.deliveries,
    limit: max,
  });
  out.targets = targets.length;
  out.truncated = truncated;

  const replayOne = hooks.replayOne ?? replayStage2ForMeeting;
  for (const t of targets) {
    try {
      const r = await replayOne(deps as MeetingNotesDeps, { meetingId: t.meetingId, runId: args.runId });
      out.replayed.push({ meetingId: t.meetingId, edges: r?.stats?.edges ?? 0 });
    } catch (e) {
      out.replayed.push({ meetingId: t.meetingId, edges: 0, error: (e as Error).message });
    }
  }
  return out;
}

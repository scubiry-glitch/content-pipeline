// ADR-006 阶段 2a：故事线重整任务。读当前投影 → 与上次快照比对 → 写变更日志 → 替换快照。
// 只记录，不改线、不改人工成员决定；首次运行只建立基线，不产生日志。
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { recordRun } from '../operations/runs.js';
import { loadKnowledgeProjection } from '../views/projection.js';
import { readDecisions } from './editorial.js';
import type { StorylineQueryClient } from './repository.js';
import {
  diffMembership,
  snapshotFromProjection,
  summarizeEvents,
  type MembershipRow,
  type ProjectionLineLike,
  type ReorgEvent,
} from './reorg.js';

export type ReorgTrigger = 'cron' | 'manual' | 'cli';

export interface ReorgOptions {
  trigger: ReorgTrigger;
  apply: boolean;
  now?: Date;
  /** 测试注入；缺省读全工作区（不限分组）的知识库投影 */
  load?: (db: StorylineQueryClient, ws: string) => Promise<{ lines: ProjectionLineLike[] }>;
}

export interface ReorgResult {
  baseline: boolean;
  applied: boolean;
  lines: number;
  members: number;
  events: ReorgEvent[];
  counts: Record<string, number>;
}

const defaultLoad = (db: StorylineQueryClient, ws: string) => loadKnowledgeProjection(db, ws, null);

async function reorgReady(db: StorylineQueryClient): Promise<boolean> {
  const r = await db.query(
    "SELECT to_regclass('content_storyline_membership') IS NOT NULL AND to_regclass('content_storyline_reorg_events') IS NOT NULL AS ready",
  );
  return Boolean(r.rows[0]?.ready);
}

async function readSnapshot(db: StorylineQueryClient, ws: string): Promise<MembershipRow[]> {
  const r = await db.query(
    `SELECT line_key, line_label, member_kind, member_id, reason FROM content_storyline_membership
     WHERE workspace_id=$1 ORDER BY line_key, member_kind, member_id`,
    [ws],
  );
  return r.rows.map((x) => ({ lineKey: x.line_key, lineLabel: x.line_label, kind: x.member_kind, id: x.member_id, reason: x.reason }));
}

async function hasHistory(db: StorylineQueryClient, ws: string): Promise<boolean> {
  const r = await db.query(
    'SELECT EXISTS (SELECT 1 FROM content_storyline_reorg_events WHERE workspace_id=$1) AS any',
    [ws],
  );
  return Boolean(r.rows[0]?.any);
}

async function writeReorg(
  db: StorylineQueryClient,
  ws: string,
  next: MembershipRow[],
  events: ReorgEvent[],
  trigger: ReorgTrigger,
  now: Date,
) {
  if (events.length)
    await db.query(
      `INSERT INTO content_storyline_reorg_events
         (workspace_id,run_at,trigger,event,line_key,line_label,member_kind,member_id,from_line_key,from_line_label,reason)
       SELECT $1,$3,$4,e.event,e.line_key,e.line_label,e.member_kind,e.member_id,e.from_line_key,e.from_line_label,e.reason
       FROM jsonb_to_recordset($2::jsonb) AS e(event text,line_key text,line_label text,member_kind text,member_id text,
         from_line_key text,from_line_label text,reason text)`,
      [
        ws,
        JSON.stringify(
          events.map((e) => ({
            event: e.event, line_key: e.lineKey, line_label: e.lineLabel, member_kind: e.kind, member_id: e.id,
            from_line_key: e.fromLineKey, from_line_label: e.fromLineLabel, reason: e.reason,
          })),
        ),
        now,
        trigger,
      ],
    );
  const rows = JSON.stringify(
    next.map((r) => ({ line_key: r.lineKey, line_label: r.lineLabel, member_kind: r.kind, member_id: r.id, reason: r.reason })),
  );
  await db.query(
    `DELETE FROM content_storyline_membership s WHERE s.workspace_id=$1 AND NOT EXISTS (
       SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS n(line_key text,member_kind text,member_id text)
       WHERE (n.line_key,n.member_kind,n.member_id)=(s.line_key,s.member_kind,s.member_id))`,
    [ws, rows],
  );
  // first_seen_at 只在第一次出现时写，之后只刷新标签、原因与 last_seen_at
  await db.query(
    `INSERT INTO content_storyline_membership
       (workspace_id,line_key,line_label,member_kind,member_id,reason,first_seen_at,last_seen_at)
     SELECT $1,n.line_key,n.line_label,n.member_kind,n.member_id,n.reason,$3,$3
     FROM jsonb_to_recordset($2::jsonb) AS n(line_key text,line_label text,member_kind text,member_id text,reason text)
     ON CONFLICT (workspace_id,line_key,member_kind,member_id) DO UPDATE
       SET line_label=EXCLUDED.line_label, reason=EXCLUDED.reason, last_seen_at=EXCLUDED.last_seen_at`,
    [ws, rows, now],
  );
}

export async function runStorylineReorg(db: StorylineQueryClient, ws: string, opts: ReorgOptions): Promise<ReorgResult> {
  const now = opts.now ?? new Date();
  const ready = await reorgReady(db);
  if (opts.apply && !ready) throw new Error('故事线重整表不存在：迁移 033-storyline-reorg.sql 未执行');
  // 同一工作区的定时与手动重整串行，避免对同一份旧快照各记一遍日志
  if (opts.apply) await db.query("SELECT pg_advisory_xact_lock(hashtextextended('storyline-reorg:' || $1, 0))", [ws]);
  const prev = ready ? await readSnapshot(db, ws) : [];
  const baseline = !ready || (!prev.length && !(await hasHistory(db, ws)));
  const projection = await (opts.load ?? defaultLoad)(db, ws);
  const decisions = await readDecisions(db, ws, null);
  const next = snapshotFromProjection(projection.lines, decisions);
  const events = baseline ? [] : diffMembership(prev, next, decisions);
  if (opts.apply) await writeReorg(db, ws, next, events, opts.trigger, now);
  const lines = new Set(next.map((r) => r.lineKey)).size;
  return {
    baseline,
    applied: opts.apply,
    lines,
    members: next.length,
    events,
    counts: { baseline: baseline ? 1 : 0, lines, members: next.length, ...summarizeEvents(events) },
  };
}

type WorkspaceTx = <T>(ws: string, fn: (db: StorylineQueryClient) => Promise<T>) => Promise<T>;

/** 带运行回执（content_pipeline_runs，task=storyline_reorg）的正式重整 */
export function runRecordedReorg(ws: string, trigger: ReorgTrigger, tx: WorkspaceTx = withWorkspaceTx) {
  return recordRun(
    ws,
    'storyline_reorg',
    () => tx(ws, (db) => runStorylineReorg(db, ws, { trigger, apply: true })),
    (r) => r.counts,
    tx,
  );
}

export async function readReorgEvents(db: StorylineQueryClient, ws: string, opts: { days: number; limit: number }) {
  const r = await db.query(
    `SELECT id::text, run_at, trigger, event, line_key, line_label, member_kind, member_id, from_line_key, from_line_label, reason
     FROM content_storyline_reorg_events
     WHERE workspace_id=$1 AND run_at >= now() - make_interval(days => $2::int)
     ORDER BY run_at DESC, id LIMIT $3`,
    [ws, opts.days, opts.limit],
  );
  return r.rows;
}

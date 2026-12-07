// runs/staged/backfill.ts — 历史会议回填（ADR-005 §8「一键 / 手动」档、§14.4 / §14.5，G4.4）
//
// 三个档位：
//   l1      staged 全流程重跑（Stage 0–5：L1 骨架 + L2 对齐 + Stage 3 解读 + Stage 5 渲染），每场新建一条 mn_runs
//           （metadata.backfill 标记）；默认跳过已经用当前 Stage 1 prompt 版本成功跑过的会议（--force 不跳过）
//   stage2  只重放 Stage 2（保留 L1），会议必须已有 staged L1 节点；在 Stage 2 的 workspace 串行锁内执行
//   l3      不调用 LLM：refreshWorkspace 刷新派生字段 + 对目标会议做一次 relation.changed 传播（含 scope / CEO dirty）
//
// 安全约束（预设「只写脚本、默认 dry-run、不对全量数据执行」）：
//   - 必须给 --workspace、--mode、--limit；limit 硬上限 BACKFILL_HARD_LIMIT；不给 --execute 只打印计划和预估
//   - 目标按 meeting_date 升序（Stage 2 依赖时间顺序，ADR §7.2）
//   - 分批执行：批内每场之间 sleepMs，批与批之间 batchPauseMs；token 预算（默认预估 × 1.5）触顶即停；连续失败 3 场中止
//   - l1 档默认关闭「补导入重放」（MN_STAGED_REPLAY_MAX=0）：按日期升序回填时，后面的会议会在自己的 Stage 2 里看到前面的；
//     --replay 打开（成本另计，不在预估里）
//
// 纯逻辑（参数、选择、预估、编排）在这里，可以单测；CLI 在 api/src/scripts/backfill-staged.ts。

import type { DatabaseAdapter, MeetingNotesDeps } from '../../types.js';
import { SKELETON_PROMPT_VERSION } from './prompts/skeleton.js';
import { DEFAULT_STAGE3_MAX_CHARS } from './stage3.js';
import { stage3BranchesFromEnv } from './prompts/interpret.js';

export type BackfillMode = 'l1' | 'stage2' | 'l3';
export const BACKFILL_MODES: BackfillMode[] = ['l1', 'stage2', 'l3'];
/** 单次调用最多处理的会议数（硬上限，防止误对全量执行） */
export const BACKFILL_HARD_LIMIT = 50;
/** 连续失败多少场后中止（provider 限流 / 故障时不继续烧钱） */
export const MAX_CONSECUTIVE_FAILURES = 3;

export interface BackfillOptions {
  mode: BackfillMode;
  workspaceId: string;
  scopeId?: string | null;
  meetingIds?: string[] | null;
  since?: string | null;
  until?: string | null;
  limit: number;
  batchSize: number;
  sleepMs: number;
  batchPauseMs: number;
  execute: boolean;
  force: boolean;
  replay: boolean;
  /** token 上限（输入 + 输出）；null = 预估 × 1.5 */
  maxTokens: number | null;
  wikiRoot?: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function intArg(v: string | undefined, name: string, min: number, max: number, dflt: number): number {
  if (v == null) return dflt;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${name} 必须是 ${min}..${max} 的整数（收到 ${v}）`);
  return n;
}

export function parseBackfillArgs(argv: string[]): BackfillOptions {
  const a: Record<string, string> = {};
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const v = argv[i + 1];
    if (v != null && !v.startsWith('--')) { a[key] = v; i++; } else flags.add(key);
  }
  const mode = a.mode as BackfillMode;
  if (!mode || !BACKFILL_MODES.includes(mode)) throw new Error(`必须给 --mode（${BACKFILL_MODES.join(' | ')}）`);
  if (!a.workspace || !UUID_RE.test(a.workspace)) throw new Error('必须给 --workspace <uuid>（回填不跨 workspace）');
  if (a.limit == null) throw new Error(`必须给 --limit（1..${BACKFILL_HARD_LIMIT}），回填不对全量数据执行`);
  const n = Number(a.limit);
  if (!Number.isInteger(n) || n < 1 || n > BACKFILL_HARD_LIMIT) {
    throw new Error(`--limit 必须是 1..${BACKFILL_HARD_LIMIT} 的整数（收到 ${a.limit}）`);
  }
  if (a.scope && !UUID_RE.test(a.scope)) throw new Error('--scope 必须是 uuid');
  const meetingIds = a.meetings ? a.meetings.split(',').map((s) => s.trim()).filter(Boolean) : null;
  if (meetingIds && meetingIds.length > n) throw new Error(`--meetings 有 ${meetingIds.length} 场，超过 --limit ${n}`);
  for (const d of [a.since, a.until]) if (d && Number.isNaN(Date.parse(d))) throw new Error(`日期不合法：${d}`);
  return {
    mode,
    workspaceId: a.workspace,
    scopeId: a.scope ?? null,
    meetingIds,
    since: a.since ?? null,
    until: a.until ?? null,
    limit: n,
    batchSize: intArg(a['batch-size'], 'batch-size', 1, 10, 3),
    sleepMs: intArg(a['sleep-ms'], 'sleep-ms', 0, 600_000, 2_000),
    batchPauseMs: intArg(a['batch-pause-ms'], 'batch-pause-ms', 0, 3_600_000, 15_000),
    execute: flags.has('execute'),
    force: flags.has('force'),
    replay: flags.has('replay'),
    maxTokens: a['max-tokens'] != null ? intArg(a['max-tokens'], 'max-tokens', 1, 1e9, 0) : null,
    wikiRoot: a['wiki-root'] ?? null,
  };
}

// ---------- 预估 ----------

export interface CallEstimate { calls: number; inputTokens: number; outputTokens: number }

type Env = Record<string, string | undefined>;
const num = (env: Env, k: string, d: number) => {
  const n = Number(env[k]);
  return env[k] != null && env[k] !== '' && Number.isFinite(n) && n >= 0 ? n : d;
};

/**
 * 单场会议的量级估算。系数按 G4.5 实测（5 场 49 次调用、666k / 64k token）校准，可用 env 覆盖：
 * MN_BACKFILL_TOKENS_PER_CHAR（默认 0.75）。Stage 1 每段 ≤2 万字；Stage 3 转写上限 8 万字 × 分路数。
 */
export function estimateMeeting(chars: number, mode: BackfillMode, env: Env = process.env): CallEstimate {
  if (mode === 'l3') return { calls: 0, inputTokens: 0, outputTokens: 0 };
  const tpc = num(env, 'MN_BACKFILL_TOKENS_PER_CHAR', 0.75);
  const stage2 = { calls: 1, inputTokens: 12_000, outputTokens: 1_500 };
  if (mode === 'stage2') return stage2;
  const segments = Math.max(1, Math.ceil(chars / 20_000));
  const branches = stage3BranchesFromEnv(env as NodeJS.ProcessEnv);
  const s3Chars = Math.min(chars, DEFAULT_STAGE3_MAX_CHARS);
  const s1 = { calls: segments, inputTokens: Math.round(chars * tpc) + segments * 4_000, outputTokens: segments * 2_500 };
  // Stage 4 修复按 ≤10 条一批，G4.5 实测约每段 1 批
  const s4 = { calls: segments, inputTokens: segments * 6_000, outputTokens: segments * 1_500 };
  const s3 = { calls: branches, inputTokens: branches * (Math.round(s3Chars * tpc) + 5_000), outputTokens: branches * 1_800 };
  const s5 = { calls: 1, inputTokens: 3_000, outputTokens: 800 };
  const parts = [s1, s4, stage2, s3, s5];
  return {
    calls: parts.reduce((s, p) => s + p.calls, 0),
    inputTokens: parts.reduce((s, p) => s + p.inputTokens, 0),
    outputTokens: parts.reduce((s, p) => s + p.outputTokens, 0),
  };
}

export interface BackfillTarget { meetingId: string; title: string; meetingDate: string | null; chars: number }

export interface BackfillEstimate extends CallEstimate {
  meetings: number;
  chars: number;
  cost: { input: number; output: number; total: number; currency: string; priceInPerM: number; priceOutPerM: number };
}

/** 单价（每百万 token）默认是粗略的参考值，务必按实际模型用 env 覆盖 */
export function estimateBackfill(targets: BackfillTarget[], mode: BackfillMode, env: Env = process.env): BackfillEstimate {
  let calls = 0; let inputTokens = 0; let outputTokens = 0; let chars = 0;
  for (const t of targets) {
    const e = estimateMeeting(t.chars, mode, env);
    calls += e.calls; inputTokens += e.inputTokens; outputTokens += e.outputTokens; chars += t.chars;
  }
  const priceInPerM = num(env, 'MN_BACKFILL_PRICE_IN_PER_M', 2);
  const priceOutPerM = num(env, 'MN_BACKFILL_PRICE_OUT_PER_M', 8);
  const input = (inputTokens / 1e6) * priceInPerM;
  const output = (outputTokens / 1e6) * priceOutPerM;
  return {
    meetings: targets.length, chars, calls, inputTokens, outputTokens,
    cost: { input, output, total: input + output, currency: env.MN_BACKFILL_CURRENCY || 'CNY', priceInPerM, priceOutPerM },
  };
}

// ---------- 选择目标 ----------

export interface SelectResult {
  targets: BackfillTarget[];
  /** 满足 workspace / scope / id / 日期过滤的会议总数（不含档位资格过滤与 limit） */
  matched: number;
  skipped: { alreadyDone?: number; noL1?: number };
}

const STAGE1_PREFIX = SKELETON_PROMPT_VERSION;

export async function selectBackfillTargets(
  db: DatabaseAdapter,
  opts: Pick<BackfillOptions, 'mode' | 'workspaceId' | 'scopeId' | 'meetingIds' | 'since' | 'until' | 'limit' | 'force'>,
): Promise<SelectResult> {
  const params: any[] = [opts.workspaceId];
  const where: string[] = [
    `m.workspace_id = $1::uuid`,
    `a.content IS NOT NULL AND length(a.content) > 0`,
  ];
  if (opts.scopeId) {
    params.push(opts.scopeId);
    where.push(`EXISTS (SELECT 1 FROM mn_scope_members sm WHERE sm.scope_id = $${params.length}::uuid AND sm.meeting_id::text = m.id)`);
  }
  if (opts.meetingIds && opts.meetingIds.length > 0) {
    params.push(opts.meetingIds);
    where.push(`m.id = ANY($${params.length}::text[])`);
  }
  if (opts.since) { params.push(opts.since); where.push(`m.meeting_date >= $${params.length}::timestamptz`); }
  if (opts.until) { params.push(opts.until); where.push(`m.meeting_date < $${params.length}::timestamptz`); }

  // 档位资格
  const doneExpr = `EXISTS (SELECT 1 FROM mn_runs r
       WHERE r.scope_kind = 'meeting' AND r.scope_id::text = m.id AND r.state = 'succeeded'
         AND r.metadata->>'mode' = 'staged'
         AND r.metadata->'staged'->'stage1'->>'promptVersion' = '${STAGE1_PREFIX}')`;
  const hasL1Expr = `(EXISTS (SELECT 1 FROM mn_decisions d WHERE d.meeting_id::text = m.id AND d.source = 'staged' AND d.node_status = 'active')
       OR EXISTS (SELECT 1 FROM mn_commitments c WHERE c.meeting_id::text = m.id AND c.source = 'staged' AND c.node_status = 'active')
       OR EXISTS (SELECT 1 FROM mn_assumptions x WHERE x.meeting_id::text = m.id AND x.source = 'staged' AND x.node_status = 'active')
       OR EXISTS (SELECT 1 FROM mn_open_questions q WHERE q.first_raised_meeting_id::text = m.id AND q.source = 'staged' AND q.node_status = 'active'))`;
  const eligible: string[] = [];
  if (opts.mode === 'l1' && !opts.force) eligible.push(`NOT ${doneExpr}`);
  if (opts.mode === 'stage2') eligible.push(hasL1Expr);

  const from = `FROM v_mn_meeting m JOIN assets a ON a.id = m.id WHERE ${where.join(' AND ')}`;
  const countSql = `SELECT count(*)::int AS matched,
       count(*) FILTER (WHERE ${doneExpr})::int AS done,
       count(*) FILTER (WHERE NOT ${hasL1Expr})::int AS no_l1
     ${from}`;
  const cnt = (await db.query(countSql, params)).rows?.[0] ?? {};

  const listParams = [...params, opts.limit];
  const listSql = `SELECT m.id AS meeting_id, m.title, m.meeting_date, length(a.content)::int AS chars
     ${from}${eligible.length ? ' AND ' + eligible.join(' AND ') : ''}
     ORDER BY m.meeting_date ASC, m.id ASC
     LIMIT $${listParams.length}`;
  const rows = (await db.query(listSql, listParams)).rows ?? [];
  const skipped: SelectResult['skipped'] = {};
  if (opts.mode === 'l1' && !opts.force) skipped.alreadyDone = Number(cnt.done ?? 0);
  if (opts.mode === 'stage2') skipped.noL1 = Number(cnt.no_l1 ?? 0);
  return {
    targets: rows.map((r: any) => ({
      meetingId: String(r.meeting_id),
      title: String(r.title ?? ''),
      meetingDate: r.meeting_date ? new Date(r.meeting_date).toISOString() : null,
      chars: Number(r.chars ?? 0),
    })),
    matched: Number(cnt.matched ?? 0),
    skipped,
  };
}

export function planBatches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  const n = Math.max(1, Math.floor(size));
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

// ---------- 编排 ----------

export interface ExecResult { ok: boolean; calls: number; inputTokens: number; outputTokens: number; runId?: string | null; detail?: unknown }

export interface BackfillItemResult {
  meetingId: string;
  ok: boolean;
  skipped?: boolean;
  error?: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  runId?: string | null;
  detail?: unknown;
}

export interface BackfillReport {
  mode: BackfillMode;
  executed: boolean;
  targets: BackfillTarget[];
  matched: number;
  skipped: SelectResult['skipped'];
  estimate: BackfillEstimate;
  maxTokens: number;
  results: BackfillItemResult[];
  usage: { calls: number; inputTokens: number; outputTokens: number };
  stoppedReason: string | null;
}

export interface BackfillHooks {
  select?: (db: DatabaseAdapter, opts: BackfillOptions) => Promise<SelectResult>;
  runL1?: (deps: MeetingNotesDeps, target: BackfillTarget, opts: BackfillOptions) => Promise<ExecResult>;
  runStage2?: (deps: MeetingNotesDeps, target: BackfillTarget, opts: BackfillOptions) => Promise<ExecResult>;
  runL3?: (deps: MeetingNotesDeps, targets: BackfillTarget[], opts: BackfillOptions) => Promise<ExecResult>;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
}

const byDate = (a: BackfillTarget, b: BackfillTarget) => {
  const ta = a.meetingDate ? Date.parse(a.meetingDate) : Number.POSITIVE_INFINITY;
  const tb = b.meetingDate ? Date.parse(b.meetingDate) : Number.POSITIVE_INFINITY;
  return ta - tb || a.meetingId.localeCompare(b.meetingId);
};

export async function runBackfill(
  deps: MeetingNotesDeps,
  opts: BackfillOptions,
  hooks: BackfillHooks = {},
): Promise<BackfillReport> {
  const log = hooks.log ?? (() => {});
  const sleep = hooks.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const sel = await (hooks.select ?? selectBackfillTargets)(deps.db, opts);
  const targets = [...sel.targets].sort(byDate).slice(0, opts.limit);
  const estimate = estimateBackfill(targets, opts.mode);
  const maxTokens = opts.maxTokens ?? Math.ceil((estimate.inputTokens + estimate.outputTokens) * 1.5);
  const report: BackfillReport = {
    mode: opts.mode, executed: false, targets, matched: sel.matched, skipped: sel.skipped, estimate, maxTokens,
    results: [], usage: { calls: 0, inputTokens: 0, outputTokens: 0 }, stoppedReason: null,
  };
  if (!opts.execute || targets.length === 0) return report;
  report.executed = true;

  const add = (r: BackfillItemResult) => {
    report.results.push(r);
    report.usage.calls += r.calls;
    report.usage.inputTokens += r.inputTokens;
    report.usage.outputTokens += r.outputTokens;
  };

  if (opts.mode === 'l3') {
    const exec = hooks.runL3 ?? defaultRunL3;
    const t0 = Date.now();
    try {
      const r = await exec(deps, targets, opts);
      add({ meetingId: `workspace:${opts.workspaceId}`, ok: r.ok, calls: 0, inputTokens: 0, outputTokens: 0, ms: Date.now() - t0, detail: r.detail });
    } catch (e) {
      add({ meetingId: `workspace:${opts.workspaceId}`, ok: false, error: (e as Error).message, calls: 0, inputTokens: 0, outputTokens: 0, ms: Date.now() - t0 });
    }
    return report;
  }

  const exec = opts.mode === 'l1' ? hooks.runL1 ?? defaultRunL1 : hooks.runStage2 ?? defaultRunStage2;
  const prevReplay = process.env.MN_STAGED_REPLAY_MAX;
  if (opts.mode === 'l1' && !opts.replay) process.env.MN_STAGED_REPLAY_MAX = '0';
  let failures = 0;
  try {
    const batches = planBatches(targets, opts.batchSize);
    outer: for (let b = 0; b < batches.length; b++) {
      if (b > 0 && opts.batchPauseMs > 0) await sleep(opts.batchPauseMs);
      for (let i = 0; i < batches[b].length; i++) {
        const t = batches[b][i];
        if (report.usage.inputTokens + report.usage.outputTokens >= maxTokens) {
          report.stoppedReason = `token 预算已用完（${maxTokens}）`;
          break outer;
        }
        if (i > 0 && opts.sleepMs > 0) await sleep(opts.sleepMs);
        log(`▶ [${b + 1}/${batches.length}] ${t.meetingId.slice(0, 8)} ${t.meetingDate?.slice(0, 10) ?? '—'} ${t.title}（${t.chars} 字）`);
        const t0 = Date.now();
        try {
          const r = await exec(deps, t, opts);
          add({ meetingId: t.meetingId, ok: r.ok, calls: r.calls, inputTokens: r.inputTokens, outputTokens: r.outputTokens, ms: Date.now() - t0, runId: r.runId ?? null, detail: r.detail });
          failures = r.ok ? 0 : failures + 1;
        } catch (e) {
          add({ meetingId: t.meetingId, ok: false, error: (e as Error).message, calls: 0, inputTokens: 0, outputTokens: 0, ms: Date.now() - t0 });
          failures++;
        }
        if (failures >= MAX_CONSECUTIVE_FAILURES) {
          report.stoppedReason = `连续失败 ${failures} 场，中止`;
          break outer;
        }
      }
    }
  } finally {
    if (opts.mode === 'l1' && !opts.replay) {
      if (prevReplay === undefined) delete process.env.MN_STAGED_REPLAY_MAX;
      else process.env.MN_STAGED_REPLAY_MAX = prevReplay;
    }
  }
  const done = new Set(report.results.map((r) => r.meetingId));
  for (const t of targets) {
    if (!done.has(t.meetingId)) {
      report.results.push({ meetingId: t.meetingId, ok: false, skipped: true, calls: 0, inputTokens: 0, outputTokens: 0, ms: 0 });
    }
  }
  return report;
}

// ---------- 默认执行器（真实库 + 真实 LLM；单测通过 hooks 替换） ----------

async function withUsage<T>(fn: () => Promise<T>): Promise<{ value: T; usage: { input: number; output: number; calls: number } }> {
  const { llmUsageStorage } = await import('../../adapters/pipeline.js');
  const counter = { input: 0, output: 0, calls: 0 };
  const value = await llmUsageStorage.run(counter, fn);
  return { value, usage: counter };
}

/** 没有 eventBus（脚本环境）时直接同步传播；有 eventBus 时 runner 已经发过事件 */
async function propagateIfNoBus(deps: MeetingNotesDeps, workspaceId: string, meetingIds: string[], cause: string) {
  if ((deps as any).eventBus) return null;
  const { propagateRelationChange } = await import('../../l3/propagation.js');
  return propagateRelationChange(deps.db, { workspaceId, meetingIds, cause });
}

export async function defaultRunL1(deps: MeetingNotesDeps, target: BackfillTarget, opts: BackfillOptions): Promise<ExecResult> {
  const { runStagedMode } = await import('./stagedRunner.js');
  const ins = await deps.db.query(
    `INSERT INTO mn_runs (scope_kind, scope_id, axis, sub_dims, preset, state, triggered_by, metadata, workspace_id, started_at)
     VALUES ('meeting', $1::uuid, 'all', '{}', 'standard', 'running', 'manual', $2::jsonb, $3, NOW())
     RETURNING id::text AS id`,
    [target.meetingId, JSON.stringify({ mode: 'staged', backfill: { tier: 'l1', at: new Date().toISOString() } }), opts.workspaceId],
  );
  const runId = String(ins.rows[0].id);
  const t0 = Date.now();
  try {
    const { value, usage } = await withUsage(() =>
      runStagedMode(deps, { runId, meetingId: target.meetingId, wikiRoot: opts.wikiRoot ?? null, writeStep: async () => {} }),
    );
    await deps.db.query(
      `UPDATE mn_runs SET state = 'succeeded', finished_at = NOW(), cost_ms = $2, cost_tokens = $3,
              metadata = metadata || jsonb_build_object('inputTokens', $4::int, 'outputTokens', $5::int, 'llmCalls', $6::int)
        WHERE id = $1`,
      [runId, Date.now() - t0, usage.input + usage.output, usage.input, usage.output, usage.calls],
    );
    const prop = await propagateIfNoBus(deps, opts.workspaceId, [target.meetingId], 'backfill.l1');
    return {
      ok: true, calls: usage.calls, inputTokens: usage.input, outputTokens: usage.output, runId,
      detail: {
        nodes: value.persisted.nodes, l2: value.stage2?.stats?.edges ?? null,
        stage3Relations: value.stage3?.stats?.relations ?? null, dirtyScopes: prop?.dirtyScopes.length ?? null,
      },
    };
  } catch (e) {
    await deps.db.query(`UPDATE mn_runs SET state = 'failed', finished_at = NOW(), error_message = $2 WHERE id = $1`, [
      runId, (e as Error).message.slice(0, 500),
    ]);
    throw e;
  }
}

export async function defaultRunStage2(deps: MeetingNotesDeps, target: BackfillTarget, opts: BackfillOptions): Promise<ExecResult> {
  const { stage2WorkspaceLock } = await import('./stagedRunner.js');
  const { replayStage2ForMeeting } = await import('./stage2Replay.js');
  const priority = target.meetingDate ? Date.parse(target.meetingDate) : Number.POSITIVE_INFINITY;
  const { value, usage } = await withUsage(() =>
    stage2WorkspaceLock.run(opts.workspaceId, priority, () => replayStage2ForMeeting(deps, { meetingId: target.meetingId, runId: null })),
  );
  const ok = !value.skipped && value.errors.length === 0;
  const prop = ok ? await propagateIfNoBus(deps, opts.workspaceId, [target.meetingId], 'backfill.stage2') : null;
  return {
    ok, calls: usage.calls, inputTokens: usage.input, outputTokens: usage.output,
    detail: { skipped: value.skipped, edges: value.stats.edges, proposed: value.stats.proposed, errors: value.errors.slice(0, 3), dirtyScopes: prop?.dirtyScopes.length ?? null },
  };
}

export async function defaultRunL3(deps: MeetingNotesDeps, targets: BackfillTarget[], opts: BackfillOptions): Promise<ExecResult> {
  const { refreshWorkspace } = await import('../../l3/derivedRefresher.js');
  const { propagateRelationChange } = await import('../../l3/propagation.js');
  const refreshed = await refreshWorkspace(deps.db, opts.workspaceId);
  const prop = await propagateRelationChange(deps.db, {
    workspaceId: opts.workspaceId, meetingIds: targets.map((t) => t.meetingId), cause: 'backfill.l3',
  });
  return {
    ok: true, calls: 0, inputTokens: 0, outputTokens: 0,
    detail: { nodes: refreshed.nodes, relations: prop.relations, dirtyScopes: prop.dirtyScopes.length, needsReview: prop.needsReview },
  };
}

// ---------- 输出 ----------

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function renderBackfillPlan(p: Pick<BackfillReport, 'mode' | 'targets' | 'estimate' | 'matched' | 'skipped'> & { execute: boolean; maxTokens?: number }): string {
  const e = p.estimate;
  const lines = [
    `回填档位：${p.mode}（${p.execute ? '执行' : 'dry-run，不调用 LLM、不写库'}）`,
    `范围内会议：${p.matched} 场；本次目标：${p.targets.length} 场` +
      (p.skipped.alreadyDone != null ? `；已用当前版本跑过（跳过）：${p.skipped.alreadyDone}` : '') +
      (p.skipped.noL1 != null ? `；没有 staged L1（跳过）：${p.skipped.noL1}` : ''),
    `预估：${e.chars} 字，LLM 调用 ${e.calls} 次，输入 ${k(e.inputTokens)} / 输出 ${k(e.outputTokens)} token，` +
      `约 ${e.cost.total.toFixed(2)} ${e.cost.currency}（单价 输入 ${e.cost.priceInPerM} / 输出 ${e.cost.priceOutPerM} 每百万 token，粗估）`,
  ];
  if (p.maxTokens) lines.push(`token 上限：${k(p.maxTokens)}（超过即停止）`);
  for (const t of p.targets) {
    const m = estimateMeeting(t.chars, p.mode);
    lines.push(`  ${t.meetingDate?.slice(0, 10) ?? '—'}  ${t.meetingId}  ${String(t.chars).padStart(6)} 字  ${m.calls} 次调用  ${t.title}`);
  }
  return lines.join('\n');
}

// staged.ts — mn_archive_quality.staged_repairs 消费者（笔记本私有）
// 逐票：事务内（BEGIN…ROLLBACK）跑 runStagedMode 全量 stages，mn_runs 用主机分配的 run_id，
// 所有 pipeline 写入只经事务内 db；eventBus 不发送；wiki 写私有临时目录并清理；
// MN_STAGED_REPLAY_MAX=0 关闭跨会议 replay/backfill；成功后在另一连接 CAS 落候选与收据。
// 纪律：日志/usage 只含 id、计数、状态码；绝不输出原文、prompt、模型原文回执、凭证。
// 崩溃安全：一次 ID 一次整篇尝试（attempts 上限 1）；租约过期的 running 行收敛为
// failed/error_code=expired_lease_needs_check（待核对，不自动重复）。

import type { MiniSession } from './mini.js';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let standalone: Awaited<ReturnType<typeof initStandalone>>;
async function initStandalone() {
  const API_ROOT = '/Users/scubiry/worker/content-pipeline/api';

  // api 的 db/connection 与 providers 读取 process.env；只注入 DB_* 与 staged 开关，
  // 不引入 worker.env 的网关遗留变量。
  (function initEnv() {
    try {
      for (const line of readFileSync('/Users/scubiry/worker/worker.env', 'utf-8').split('\n')) {
        const m = line.match(/^(DB_[A-Z_0-9]+)=(.*)$/);
        if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
      }
    } catch { /* ignore */ }
    process.env.MN_STAGED_LLM = 'claude-cli';    // staged 全部 LLM → router provider=claude-cli（Bella wrapper）
    process.env.MN_STAGED_REPLAY_MAX = '0';      // 关闭跨会议 replay/backfill
    // 并行整篇修复：每票整程占用一个事务连接，默认池 10 不够 5 并发 + 锁/查询开销
    if (process.env.DB_POOL_MAX === undefined) process.env.DB_POOL_MAX = '16';
  })();

  const { getClient, createPool } = await import(`${API_ROOT}/src/db/connection.ts`);
  // 单例池级守卫：空闲 client 被 pg-pool 上抛 pool 'error' 时避免未处理事件崩进程（同 runner.ts 57P01 守卫）
  try {
    createPool().on('error', (e: Error) => {
      try {
        console.log(`${new Date().toISOString()} db-pool-error(singleton) code=${(e as unknown as { code?: string }).code ?? 'N/A'} msg=${String(e?.message ?? '').replace(/\s+/g, ' ').slice(0, 120)}`);
      } catch { /* ignore */ }
    });
  } catch { /* pool 未初始化时忽略；57P01 client 守卫已在 runner.ts 全局生效 */ }
  const { initLLMRouter } = await import(`${API_ROOT}/src/providers/index.ts`);
  const {
    createPipelineDeps, createPipelineDBAdapter, llmUsageStorage,
  } = await import(`${API_ROOT}/src/modules/meeting-notes/adapters/pipeline.ts`);
  const { runStagedMode } = await import(`${API_ROOT}/src/modules/meeting-notes/runs/staged/stagedRunner.ts`);
  const { withRunArchive, takeBellaUsage } = await import(`${API_ROOT}/src/lib/archiveBatch.ts`);

  // router 初始化失败不应拖垮审读主进程：staged 循环自行禁用并记录
  let stagedInitError: string | null = null;
  try { initLLMRouter(); } catch (e) { stagedInitError = String((e as Error)?.message ?? e).slice(0, 200); }

  return {
    getClient, createPipelineDeps, createPipelineDBAdapter, llmUsageStorage,
    runStagedMode, withRunArchive, takeBellaUsage, stagedInitError,
  };
}

export interface StagedCtx {
  pool: any;
  mini?: MiniSession;
  log: (msg: string) => void;
  isStopping: () => boolean;
  owner: string;
  batchId: string;
  workspaceId: string;
  targetWorker: string;
  capacity: number;
  lockText: string;
  leaseSecs: number;
  renewSecs: number;
  /** staged 并行 worker 数（默认 1=旧串行行为）；受 capacity/复检预留约束 */
  stagedConcurrency?: number;
  /** reviews 表 MAX_ATTEMPTS：有排队 after 复检时为复检预留 1 个槽 */
  reviewMaxAttempts?: number;
  /** 与 reviews workerLoop 同源的停止检查（置位 stopping）；每轮领取前调用 */
  checkStop?: () => void;
  wrapperHost: () => string;
  requestModel: () => string | undefined;
}

const TABLE = 'mn_archive_quality.staged_repairs';
const REVIEWS = 'mn_archive_quality.reviews';
const MAX_ATTEMPTS_STAGED = 1;        // 一次 ID 一次整篇尝试
const IDLE_POLL_MS = 20_000;

interface StagedRow {
  meeting_id: string; run_id: string; source_hash: string; analysis_hash: string;
  review_input_hash: string; attempts: number; input: any;
}

/** 容量锁共享 '20261208-laptop:quality-capacity'；容量扣除三处占用后领取。 */
export async function claimStaged(ctx: StagedCtx): Promise<StagedRow | 'capacity' | null> {
  const c = await ctx.pool.connect();
  let cErr: unknown; // 57P01/连接终止时该 client 已失效，不可放回可租池
  try {
    await c.query('BEGIN');
    const lock = await c.query(`SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS got`, [ctx.lockText]);
    if (!lock.rows[0].got) { await c.query('ROLLBACK'); return null; }
    // 崩溃/失联收敛：过期租约 → failed（待核对，不自动重复）
    await c.query(
      `UPDATE ${TABLE} q SET state='failed', error_code='expired_lease_needs_check', lease_owner=NULL, lease_until=NULL, updated_at=now()
       WHERE batch_id=$1 AND workspace_id=$2 AND state='running' AND lease_until < now()
         ${ctx.mini?.guard(3) ?? ''}`,
      [ctx.batchId, ctx.workspaceId, ...(ctx.mini ? [ctx.mini.instance] : [])]);
    const mnRuns = await c.query(
      `SELECT count(*)::int AS n FROM mn_runs
       WHERE metadata->>'archiveBatchId' = $1 AND target_worker = $2 AND state IN ('queued','running')
       ${ctx.mini ? 'AND workspace_id=$3' : ''}`,
      [ctx.batchId, ctx.targetWorker, ...(ctx.mini ? [ctx.workspaceId] : [])]);
    const reviewsActive = await c.query(
      `SELECT count(*)::int AS n FROM ${REVIEWS}
       WHERE batch_id=$1 AND workspace_id=$2 AND state='running' AND lease_until > now()`,
      [ctx.batchId, ctx.workspaceId]);
    const stagedActive = await c.query(
      `SELECT count(*)::int AS n FROM ${TABLE}
       WHERE batch_id=$1 AND workspace_id=$2 AND state='running' AND lease_until > now()`,
      [ctx.batchId, ctx.workspaceId]);
    // 复检预留：有排队的 after 复检时，staged 只用到 capacity-1 个槽，保 1 槽给复检
    let reserve = 0;
    if (ctx.reviewMaxAttempts !== undefined) {
      const afterWaiting = await c.query(
        `SELECT count(*)::int AS n FROM ${REVIEWS} q
         WHERE batch_id=$1 AND workspace_id=$2 AND pass='after' AND state='queued'
           AND COALESCE(attempts,0) < $3
           ${ctx.mini ? "AND q.input->>'scope'='in_scope' " + ctx.mini.guard(4) : ''}`,
        [ctx.batchId, ctx.workspaceId, ctx.reviewMaxAttempts, ...(ctx.mini ? [ctx.mini.instance] : [])]);
      if (afterWaiting.rows[0].n > 0) reserve = 1;
    }
    const capacity = ctx.capacity - mnRuns.rows[0].n - reviewsActive.rows[0].n - stagedActive.rows[0].n - reserve;
    if (!(capacity > 0)) { await c.query('ROLLBACK'); return 'capacity'; }
    const q = await c.query(
      `WITH cand AS (
         SELECT meeting_id, run_id FROM ${TABLE} q
         WHERE batch_id=$1 AND workspace_id=$2 AND state='queued' AND attempts < $3
           ${ctx.mini?.guard(6) ?? ''}
         ORDER BY meeting_id ASC
         FOR UPDATE SKIP LOCKED LIMIT 1
       )
       UPDATE ${TABLE} r SET state='running', lease_owner=$4,
         lease_until = now() + make_interval(secs => $5),
         attempts = r.attempts + 1, updated_at = now()
       FROM cand
       WHERE r.batch_id=$1 AND r.workspace_id=$2 AND r.meeting_id=cand.meeting_id AND r.run_id=cand.run_id
       RETURNING r.meeting_id, r.run_id, r.source_hash, r.analysis_hash, r.review_input_hash, r.attempts, r.input`,
      [ctx.batchId, ctx.workspaceId, MAX_ATTEMPTS_STAGED, ctx.owner, ctx.leaseSecs, ...(ctx.mini ? [ctx.mini.instance] : [])]);
    if (ctx.mini && !ctx.mini.canClaim()) { await c.query('ROLLBACK'); return null; }
    await c.query('COMMIT');
    return (q.rows[0] as StagedRow) ?? null;
  } catch (e) {
    cErr = e; // 失败标记：finally 里 release(error) 直接丢弃该 client（覆盖错误已触发的情况）
    try { await c.query('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  } finally {
    c.release(cErr); // 成功路径 cErr=undefined 等价 release()
  }
}

/** 版本条件：reviews 锚行（before/done/in_scope，四哈希一致）+ 资产哈希一致。失败 → version_changed。 */
async function verifyVersions(ctx: StagedCtx, row: StagedRow): Promise<string | null> {
  const anchor = await ctx.pool.query(
    `SELECT 1 FROM ${REVIEWS}
     WHERE batch_id=$1 AND workspace_id=$2 AND meeting_id=$3 AND pass='before' AND state='done'
       AND input_hash=$4 AND source_hash=$5 AND analysis_hash=$6
       AND input->>'scope' = 'in_scope' LIMIT 1`,
    [ctx.batchId, ctx.workspaceId, row.meeting_id, row.review_input_hash, row.source_hash, row.analysis_hash]);
  if (anchor.rowCount === 0) return 'no_matching_before_review';
  const asset = await ctx.pool.query(
    `SELECT encode(sha256(convert_to(content,'UTF8')),'hex') AS sh,
            encode(sha256(convert_to(coalesce((metadata->'analysis')::text,''),'UTF8')),'hex') AS ah
     FROM assets WHERE id = $1 ${ctx.mini?.assetGuard ?? ''}`,
    [row.meeting_id, ...(ctx.mini ? [ctx.workspaceId] : [])]);
  if (asset.rowCount === 0) return 'asset_missing';
  const a = asset.rows[0];
  if (String(a.sh) !== String(row.source_hash).trim().toLowerCase()
    || String(a.ah) !== String(row.analysis_hash).trim().toLowerCase()) return 'hash_mismatch';
  return null;
}

function renewLoop(ctx: StagedCtx, row: StagedRow, lost: { v: boolean }): NodeJS.Timeout {
  const t = setInterval(async () => {
    try {
      const r = await ctx.pool.query(
        `UPDATE ${TABLE} SET lease_until = now() + make_interval(secs => $5), updated_at = now()
         WHERE batch_id=$1 AND workspace_id=$2 AND meeting_id=$3 AND run_id=$4::uuid
           AND state='running' AND lease_owner=$6
           ${ctx.mini ? 'AND lease_until>clock_timestamp()' : ''}`,
        [ctx.batchId, ctx.workspaceId, row.meeting_id, row.run_id, ctx.leaseSecs, ctx.owner]);
      if (r.rowCount === 0) { lost.v = true; ctx.log(`staged lease-lost meeting=${row.meeting_id} run=${row.run_id}`); }
    } catch (e) {
      if (ctx.mini) lost.v = true;
      else ctx.log(`staged lease-renew-error meeting=${row.meeting_id} err=${(e as Error).message.slice(0, 120)}`);
    }
  }, ctx.renewSecs * 1000);
  t.unref();
  return t;
}

async function casFinish(ctx: StagedCtx, row: StagedRow, set: string, params: any[], delivery = false): Promise<boolean> {
  const r = await ctx.pool.query(
    `UPDATE ${TABLE} q SET ${set}, updated_at = now()
     WHERE batch_id=$1 AND workspace_id=$2 AND meeting_id=$3 AND run_id=$4::uuid
       AND state='running' AND lease_owner=$5 AND source_hash=$6 AND analysis_hash=$7
       ${ctx.mini ? `AND lease_until>clock_timestamp() AND review_input_hash=$${8 + params.length}` : ''}
       ${ctx.mini && delivery ? ctx.mini.guard(9 + params.length, 'staged') : ''}`,
    [ctx.batchId, ctx.workspaceId, row.meeting_id, row.run_id, ctx.owner, row.source_hash, row.analysis_hash, ...params,
      ...(ctx.mini ? [row.review_input_hash] : []), ...(ctx.mini && delivery ? [ctx.mini.instance] : [])]);
  return r.rowCount === 1;
}

function sanitizeErr(e: any): string {
  return String(e?.message ?? e).replace(/[^\x20-\x7e一-鿿]/g, ' ').slice(0, 160);
}

/** 组装候选结果（仅结构化候选 + 短引句 + 映射；无原始模型响应/完整正文） */
function buildResult(row: StagedRow, out: any): any | { fail: string } {
  const s5 = out.stage5;
  if (!s5 || s5.stats?.analysis === 'failed' || !s5.analysis) return { fail: 'stage5_failed' };
  const a = s5.analysis;
  const stage0 = out.stage0;
  const nameById = new Map<string, string>();
  for (const p of stage0.people ?? []) {
    if (p?.id) nameById.set(String(p.id), String(p.name ?? ''));
  }
  for (const sp of stage0.speakers ?? []) {
    if (sp?.personId && !nameById.has(sp.personId)) nameById.set(sp.personId, String(sp.label ?? ''));
  }
  const s3 = out.stage3;
  const ob = s3?.okBranches;
  const tensionOk = !!ob && (typeof ob.has === 'function' ? ob.has('tension') : Array.isArray(ob) && ob.includes('tension'));
  const s3Tensions: any[] = tensionOk ? (s3?.output?.tensions ?? []) : [];
  const alignable = Array.isArray(s3Tensions) && s3Tensions.length === (a.tension?.length ?? 0);

  const stages: Record<string, string> = { stage0: 'ok', stage4: 'ok', stage15: 'ok' };
  stages.stage1 = out.stage1?.stats?.failedSegments === 0 ? 'ok' : 'partial';
  stages.stage2 = !out.stage2
    ? (process.env.MN_STAGED_STAGE2 === '0' ? 'off' : 'error')
    : out.stage2.skipped ? 'skipped' : (out.stage2.errors?.length ? 'partial' : 'ok');
  stages.stage3 = !s3
    ? (process.env.MN_STAGED_STAGE3 === '0' ? 'off' : 'error')
    : s3.stats?.failedGroups > 0 ? 'partial' : 'ok';
  stages.stage5 = String(s5.stats?.analysis ?? 'failed');

  const tensions = (a.tension ?? []).map((t: any, i: number) => {
    const base: any = {
      id: t.id ?? `T${i + 1}`,
      topic: t.topic ?? '',
      between_ids: t.between ?? [],
      between_names: (t.between ?? []).map((id: string) => nameById.get(id) ?? '').filter(Boolean),
      moments: t.moments ?? [],
      summary: t.summary ?? '',
    };
    if (alignable && s3Tensions[i]?.anchorTurns) base.anchors = s3Tensions[i].anchorTurns;
    return base;
  });

  const nodes = Object.values(out.persisted?.ids ?? {})
    .map((x: any) => ({ type: x?.type, id: x?.id }))
    .filter((x: any) => x.type && x.id);

  return {
    schema: 1,
    mode: 'staged',
    stages,
    analysis: {
      participants: (stage0.speakers ?? []).map((sp: any) => ({
        name: sp.label ?? '', personId: sp.personId ?? null, ref: sp.personRef ?? null,
        matchTier: sp.matchTier ?? null, speakingPct: sp.speakingPct ?? null,
      })),
      tension: a.tension ?? [],
      newCognition: a.newCognition ?? [],
      crossView: a.crossView ?? [],
      consensus: a.consensus ?? [],
      focusMap: a.focusMap ?? [],
      summary: a.summary ?? null,
    },
    graph: { tensions, nodes },
    stats: {
      stage0: { turnCount: stage0.stats?.turnCount ?? null, segmentCount: stage0.stats?.segmentCount ?? null },
      stage1: { nodes: out.stage1?.stats?.nodes ?? null, relations: out.stage1?.stats?.relations ?? null },
      stage4: { quoteHitRate: out.stage4?.report?.quotes?.hitRate ?? null, droppedNodes: out.stage4?.report?.dropped?.nodes ?? null },
      persisted: { nodes: out.persisted?.nodes ?? null, relations: out.persisted?.relations?.written ?? null },
      stage2: out.stage2 ? { edges: out.stage2.stats?.edges ?? null, proposed: out.stage2.stats?.proposed ?? null } : null,
      stage3: s3 ? { groups: s3.stats?.groups ?? null, failedGroups: s3.stats?.failedGroups ?? null, relations: s3.stats?.relations ?? null } : null,
      stage5: { narrative: s5.stats?.narrative ?? null },
    },
    version: { sourceHash: row.source_hash, analysisHash: row.analysis_hash },
    capturedAt: new Date().toISOString(),
  };
}

function usagePayload(ctx: StagedCtx, u: any, counter: any): any {
  const models = Object.assign({}, u?.models ?? {});
  return {
    host: ctx.wrapperHost(),
    hostSource: ctx.mini ? 'exchange' : 'wrapper(settings.json)',
    mode: 'staged',
    models,
    calls: counter.calls,
    inputTokens: counter.input,
    outputTokens: counter.output,
    cacheReadTokens: counter.cacheRead ?? 0,
    cacheWriteTokens: counter.cacheWrite ?? 0,
    fallback429: u?.fallback429 ?? 0,
    fallback529: u?.fallback529 ?? 0,
    receiptsMissing: Object.keys(models).length === 0,
    requestModel: ctx.requestModel(),
  };
}

/** 单票：事务内全量 staged 重跑 → ROLLBACK → 另一连接 CAS 落候选 */
export async function processStaged(ctx: StagedCtx, row: StagedRow): Promise<void> {
  const { mini } = ctx;
  const { takeBellaUsage } = mini ?? standalone;
  const tag = `staged meeting=${row.meeting_id} run=${row.run_id}`;
  const lost = { v: false };
  const renew = renewLoop(ctx, row, lost);
  let client: any = null;
  // 事务内只有一个 client：pipeline 并发调用 db.query 时，pg 8 只在内部排队并给出弃用警告
  // （Calling client.query() when the client is already executing a query，pg 9 将移除该行为）。
  // 这里显式串行：按调用顺序逐条执行；单条失败不阻塞后续查询。BEGIN/INSERT/ROLLBACK 也走同一条链。
  let txQuery: ((sql: string, p?: any[]) => Promise<any>) | null = null;
  let wikiRoot: string | null = null;
  const counter: any = { input: 0, output: 0, calls: 0, cacheRead: 0, cacheWrite: 0 };
  let bella: any = null;
  try {
    const bad = await verifyVersions(ctx, row);
    if (bad) {
      const ok = await casFinish(ctx, row,
        `state='version_changed', error_code=$8, usage=$9::jsonb, lease_owner=NULL, lease_until=NULL`,
        [bad, JSON.stringify({ host: ctx.wrapperHost(), mode: 'staged', note: bad })]);
      ctx.log(`${tag} version_changed=${ok} reason=${bad}`);
      return;
    }

    // 事务：mn_runs（主机分配 run_id）+ 全量 stages，全部写经事务内 db
    client = mini ? await mini.pool.connect() : await standalone.getClient();
    const txClient = client;
    let chain: Promise<unknown> = Promise.resolve();
    txQuery = (sql: string, p?: any[]) => {
      const run = () => txClient.query(sql, p);
      chain = chain.then(run, run);
      return chain;
    };
    await txQuery('BEGIN');
    if (mini) await txQuery("SELECT set_config('app.workspace_id',$1,true)", [ctx.workspaceId]);
    await txQuery(
      `INSERT INTO mn_runs (id, scope_kind, scope_id, axis, sub_dims, preset, state, triggered_by, metadata, workspace_id, started_at)
       VALUES ($1::uuid, 'meeting', $2::uuid, 'all', '{}', 'standard', 'running', 'manual', $3::jsonb, $4::uuid, NOW())`,
      [row.run_id, row.meeting_id, JSON.stringify({ mode: 'staged', stagedRepair: true }), ctx.workspaceId]);

    let out: any;
    if (mini) {
      const query = txQuery;
      out = await mini.withTicket({
        kind: 'staged', batchId: ctx.batchId, workspaceId: ctx.workspaceId, meetingId: row.meeting_id,
        runId: row.run_id, owner: ctx.owner, sourceHash: row.source_hash,
        analysisHash: row.analysis_hash, inputHash: row.review_input_hash,
      }, () => mini.runStaged({ query, runId: row.run_id, meetingId: row.meeting_id, counter }));
    } else {
      const { createPipelineDeps, createPipelineDBAdapter, withRunArchive, llmUsageStorage, runStagedMode } = standalone;
      const deps: any = createPipelineDeps({
        db: createPipelineDBAdapter(txQuery as any),
        experts: { invoke: async () => ({ success: false, error: 'staged-repair-stub' }) } as any,
        expertApplication: { resolveForMeetingKind: () => null, shouldSkipExpertAnalysis: () => false } as any,
      });
      deps.eventBus = undefined; // 不发送事件

      wikiRoot = mkdtempSync(join(tmpdir(), 'staged-repair-wiki-'));
      try {
        out = await withRunArchive({ runId: row.run_id, archiveBatchId: ctx.batchId }, () =>
          llmUsageStorage.run(counter, () =>
            runStagedMode(deps, {
              runId: row.run_id,
              meetingId: row.meeting_id,
              writeStep: async () => {},
              wikiRoot,
            })));
      } finally {
        try { rmSync(wikiRoot!, { recursive: true, force: true }); wikiRoot = null; } catch { /* ignore */ }
      }
    }
    bella = takeBellaUsage(row.run_id);

    // 明确要求：Stage 5 生成当前 run 的新结果，否则本票不交付候选
    const built = buildResult(row, out);
    if ('fail' in built) throw Object.assign(new Error(built.fail), { code: built.fail });

    await txQuery('ROLLBACK');
    await client.release(); client = null; txQuery = null;

    if (lost.v) throw Object.assign(new Error('lease lost before delivery'), { code: 'lease_lost' });

    const usage = usagePayload(ctx, bella, counter);
    const done = await casFinish(ctx, row,
      `state='done', result=$8::jsonb, usage=$9::jsonb, error_code=NULL, lease_owner=NULL, lease_until=NULL`,
      [JSON.stringify(built), JSON.stringify(usage)], true);
    ctx.log(`${tag} done=${done} calls=${counter.calls} tokens=${counter.input}/${counter.output} models=${JSON.stringify(bella?.models ?? {})} tensions=${built.graph.tensions.length} nodes=${built.graph.nodes.length}${bella?.fallback429 || bella?.fallback529 ? ` fallback429=${bella.fallback429} fallback529=${bella.fallback529}` : ''}${usage.receiptsMissing ? ' receiptsMissing=true' : ''}`);
    if (!done) ctx.log(`${tag} CAS missed — result discarded (lease lost or version moved)`);
  } catch (e: any) {
    const code = mini && !['stage5_failed', 'lease_lost'].includes(e?.code)
      ? 'pipeline_error' : String(e?.code ?? 'pipeline_error');
    if (!mini) ctx.log(`${tag} error code=${code} err=${sanitizeErr(e)}`);
    if (client) {
      let rbErr: unknown; // ROLLBACK 失败（如 57P01 连接终止）→ client 已失效
      try { await (txQuery ? txQuery('ROLLBACK') : client.query('ROLLBACK')); } catch (e2) { rbErr = e2; }
      try { client.release(rbErr); } catch { /* ignore */ } // release(error) 丢弃失效 client，不放回可租池
      client = null;
    }
    if (wikiRoot) { try { rmSync(wikiRoot, { recursive: true, force: true }); } catch { /* ignore */ } wikiRoot = null; }
    if (code === 'lease_lost') { ctx.log(`${tag} lease lost — not writing`); return; }
    try {
      const usage = usagePayload(ctx, bella, counter);
      const ok = await casFinish(ctx, row,
        `state='failed', error_code=$8, usage=$9::jsonb, lease_owner=NULL, lease_until=NULL`,
        [code, JSON.stringify(usage)]);
      if (!ok) ctx.log(`${tag} fail-CAS missed (lease lost)`);
    } catch (e2) {
      if (!mini) ctx.log(`${tag} fail-write error err=${sanitizeErr(e2)}`);
    }
  } finally {
    clearInterval(renew);
    if (bella === null) { try { takeBellaUsage(row.run_id); } catch { /* ignore */ } }
  }
}

/** staged 消费 worker 循环（并行 N 路；停止后不再领取新票，在途票处理完退出） */
async function stagedWorkerLoop(ctx: StagedCtx, id: number): Promise<void> {
  for (;;) {
    ctx.checkStop?.();
    if (ctx.isStopping()) return;
    try {
      const c = await claimStaged(ctx);
      if (c === 'capacity') { await sleep(15_000); continue; }
      if (!c) {
        if (ctx.isStopping()) return;
        await sleep(IDLE_POLL_MS + Math.floor(Math.random() * 5_000));
        continue;
      }
      ctx.log(`claimed staged w${id} meeting=${c.meeting_id} run=${c.run_id} attempts=${c.attempts}`);
      await processStaged(ctx, c);
    } catch (e: any) {
      ctx.log(`staged w${id} loop-error err=${sanitizeErr(e)}`);
      await sleep(20_000);
    }
  }
}

/** staged 消费主入口：并行 N 路 worker（N=stagedConcurrency，默认 1=串行；受 capacity/复检预留约束） */
export async function startStagedLoop(ctx: StagedCtx): Promise<void> {
  standalone = await initStandalone();
  const { stagedInitError } = standalone;
  const n = Math.max(1, Math.min(Number(ctx.stagedConcurrency ?? 1), ctx.capacity));
  ctx.log(`staged loop start owner=${ctx.owner} table=${TABLE} workers=${n}`);
  if (stagedInitError) {
    ctx.log(`staged loop disabled initError=${stagedInitError}`);
    return Promise.resolve();
  }
  return Promise.all(Array.from({ length: n }, (_, i) => stagedWorkerLoop(ctx, i))).then(() => undefined);
}

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

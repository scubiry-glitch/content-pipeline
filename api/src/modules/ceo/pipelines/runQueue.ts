// CEO · 任务队列轮询 + 入队
//
// 由于 mn 的 runEngine.recoverQueuedRuns 已过滤 module='mn'，CEO 需要自己的轮询拉取
// module='ceo' 的 queued 任务，跑完写回 succeeded/failed。
//
// 设计：每 15 秒扫一次 mn_runs WHERE module='ceo' AND state='queued'，单进程串行执行。
// 简化版 — 不做并发、不做心跳、不做 zombie 恢复（CEO 任务都是几秒级规则计算或 stub LLM）。

import type { CeoEngineDeps } from '../types.js';
import { handleCeoRun, type CeoRunRow } from './runHandlers.js';
import { getWorkerId, resolveTargetWorker, workerAcceptsModule } from '../../run-routing/index.js';
import {
  beijing,
  canFallbackClaimQueueItem,
  choose,
  isRetryableError,
  markWorkerCooldown,
  retryBackoffMs,
  type Worker,
} from '../../../kernel/operations/dispatchPolicy.js';

interface CeoCandidateRow extends CeoRunRow {
  target_worker?: string | null;
  preferred_worker?: string | null;
  retry_count?: number;
  max_retries?: number;
  failed_workers?: unknown;
  created_at?: string | Date | null;
}

const POLL_INTERVAL_MS = Number(process.env.CEO_RUN_POLL_MS ?? 15000);

export class CeoRunQueue {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private executing = false;

  constructor(private readonly deps: CeoEngineDeps) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    const tick = () => {
      this.drain().catch((e) => console.warn('[CeoRunQueue] drain error:', (e as Error).message));
    };
    // 首次 5s 后跑
    setTimeout(tick, 5000);
    this.timer = setInterval(tick, POLL_INTERVAL_MS);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    console.log(`[CeoRunQueue] started (poll=${POLL_INTERVAL_MS}ms, worker=${getWorkerId()})`);
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 拉一条 queued run，跑完返回；并发由 executing 标记保护 */
  async drain(): Promise<{ picked: number }> {
    if (this.executing) return { picked: 0 };
    // accept_modules 安全网：本 worker 配置不接 'ceo' module → 直接跳过本轮
    if (!workerAcceptsModule('ceo')) return { picked: 0 };
    this.executing = true;
    let picked = 0;
    try {
      const workerId = getWorkerId();
      if (workerId === beijing) return { picked: 0 };
      const dispatchCheck = await this.deps.db.query("SELECT to_regclass('dispatch_workers') AS name");
      const hasDispatch = Boolean(dispatchCheck.rows[0]?.name);

      while (this.running) {
        const r = await this.deps.db.query(
          `SELECT id::text, axis, scope_kind, scope_id::text, workspace_id::text, metadata,
                  target_worker, preferred_worker, retry_count, max_retries, failed_workers, created_at
             FROM mn_runs
            WHERE module = 'ceo' AND state = 'queued'
              AND (next_retry_at IS NULL OR next_retry_at <= NOW())
            ORDER BY created_at ASC
            LIMIT 10`,
        );
        if (r.rows.length === 0) break;

        const candidates = r.rows as CeoCandidateRow[];
        const wsIds = [...new Set(candidates.map((x) => x.workspace_id).filter((x): x is string => Boolean(x)))];
        const liveByWs = new Map<string, Worker[]>();
        if (hasDispatch && wsIds.length > 0) {
          const liveRes = await this.deps.db.query(
            `SELECT workspace_id::text AS workspace_id, worker, features, free
               FROM dispatch_workers
              WHERE workspace_id = ANY($1::uuid[]) AND NOT paused AND heartbeat > NOW() - INTERVAL '90 seconds'`,
            [wsIds],
          );
          for (const lw of liveRes.rows as Array<{
            workspace_id: string;
            worker: string;
            features: string[];
            free: number;
          }>) {
            const arr = liveByWs.get(lw.workspace_id) ?? [];
            arr.push({ worker: lw.worker, features: lw.features ?? [], free: Number(lw.free ?? 0) });
            liveByWs.set(lw.workspace_id, arr);
          }
        }

        const nowMs = Date.now();
        let chosenRow: CeoCandidateRow | null = null;
        for (const row of candidates) {
          const preferred = row.preferred_worker ?? row.target_worker ?? null;
          const liveWorkers = row.workspace_id ? (liveByWs.get(String(row.workspace_id)) ?? []) : [];
          const createdMs = row.created_at ? new Date(row.created_at).getTime() : 0;
          const queuedAgeMs = Number.isFinite(createdMs) && createdMs > 0 ? Math.max(0, nowMs - createdMs) : 0;
          const decision = canFallbackClaimQueueItem({
            task: 'ceo',
            allowBusyFallbackAfterMs: 0,
            workerId,
            preferredWorker: preferred,
            liveWorkers,
            failedWorkers: row.failed_workers,
            queuedAgeMs,
            offlineGraceMs: 60_000,
            nowMs,
          });
          if (decision.allowed) {
            chosenRow = row;
            break;
          }
        }
        if (!chosenRow) break;

        const claimed = await this.deps.db.query(
          `UPDATE mn_runs
              SET state = 'running', started_at = NOW(),
                  preferred_worker = COALESCE(preferred_worker, target_worker, 'local-mac'),
                  target_worker = $2,
                  metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('ceoRunStartedAt', NOW()::text)
            WHERE id = $1::uuid AND state = 'queued'
              AND (next_retry_at IS NULL OR next_retry_at <= NOW())
              AND EXISTS (SELECT 1 FROM dispatch_workers w WHERE w.workspace_id=mn_runs.workspace_id
                AND w.worker=$2 AND NOT w.paused AND 'ceo'=ANY(w.features)
                AND w.heartbeat>clock_timestamp()-interval '90 seconds')
            RETURNING id`,
          [chosenRow.id, workerId],
        );

        if (!claimed.rows.length) continue;
        let result: { ok: boolean; result?: unknown; error?: string };
        try {
          result = await handleCeoRun(this.deps, chosenRow);
        } catch (err) {
          result = { ok: false, error: err instanceof Error ? err.message : String(err) };
        }

        if (result.ok) {
          await this.deps.db.query(
            `UPDATE mn_runs
                SET state = 'succeeded', finished_at = NOW(),
                    progress_pct = 100,
                    metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb
              WHERE id = $1::uuid`,
            [chosenRow.id, JSON.stringify({ ceoResult: result.result })],
          );
        } else {
          const errMsg = result.error ?? '[CEO] run failed';
          const currentRetry = Number(chosenRow.retry_count ?? 0);
          const maxRetries = Number(chosenRow.max_retries ?? 2);
          if (isRetryableError(errMsg) && currentRetry < maxRetries) {
            const nextRetry = currentRetry + 1;
            const preferred = chosenRow.preferred_worker ?? chosenRow.target_worker ?? null;
            const updatedFailed = markWorkerCooldown(chosenRow.failed_workers, workerId, nextRetry);
            const liveWorkers = chosenRow.workspace_id ? (liveByWs.get(String(chosenRow.workspace_id)) ?? []) : [];
            const selected = choose('ceo', liveWorkers, {
              preferred,
              failedWorkers: updatedFailed,
              requireFree: false,
            });
            const nextWorker = selected ?? chosenRow.target_worker ?? null;
            const delayMs = retryBackoffMs(nextRetry, Boolean(selected && selected !== workerId));
            await this.deps.db.query(
              `UPDATE mn_runs
                  SET state = 'queued',
                      started_at = NULL,
                      finished_at = NULL,
                      retry_count = $2,
                      preferred_worker = COALESCE(preferred_worker, target_worker),
                      target_worker = $3,
                      next_retry_at = NOW() + ($4::int * INTERVAL '1 millisecond'),
                      failed_workers = $5::jsonb,
                      error_message = $6
                WHERE id = $1::uuid`,
              [
                chosenRow.id,
                nextRetry,
                nextWorker,
                delayMs,
                JSON.stringify(updatedFailed),
                errMsg.slice(0, 500),
              ],
            );
          } else {
            await this.deps.db.query(
              `UPDATE mn_runs
                  SET state = 'failed', finished_at = NOW(),
                      error_message = COALESCE(error_message, $2)
                WHERE id = $1::uuid`,
              [chosenRow.id, errMsg.slice(0, 500)],
            );
          }
        }
        picked++;
      }
    } finally {
      this.executing = false;
    }
    return { picked };
  }
}

/**
 * 入队一个 CEO LLM/规则任务到 mn_runs (module='ceo')
 *
 * 命名规范 (2026-05-01 重构):
 *   优先使用 `<room>-<action>` 语义化 axis (如 'warroom-sandbox', 'boardroom-rebuttal',
 *   'boardroom-annotations', 'compass-echo', 'balcony-prompt', 'panorama-aggregate').
 *
 *   也接受历史 'g1'..'g5' (legacy, 仍由 dispatcher 路由到对应 handler).
 *
 * @param axis 语义化 axis 或 g1..g5
 * @param scopeId 可选 scope 范围
 * @param metadata 任务上下文 (briefId / sandboxId / 等)
 */
export type CeoAxis =
  | 'g1' | 'g2' | 'g3' | 'g4' | 'g5'
  | `${'compass' | 'boardroom' | 'tower' | 'warroom' | 'situation' | 'balcony' | 'panorama'}-${string}`;

export async function enqueueCeoRun(
  deps: CeoEngineDeps,
  input: {
    axis: CeoAxis | string;
    scopeKind?: string;
    scopeId?: string | null;
    /** 显式指定 mn_runs.workspace_id；不传则尝试从 scope_id → mn_scopes.workspace_id 推导 */
    workspaceId?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<{ ok: boolean; runId?: string }> {
  try {
    // 路由解析 — 写入 mn_runs.target_worker，让对应 worker 独占消费
    // metadata.workerHint 显式覆盖；否则 model 命中 rule (CEO 一般不带 model)
    const meta = input.metadata as Record<string, any> | undefined;
    const targetWorker = await resolveTargetWorker(deps.db, {
      module: 'ceo',
      scopeId: input.scopeId ?? null,
      axis: input.axis,
      model: meta?.model ?? null,
      workerHint: meta?.workerHint ?? null,
    });

    // workspace 解析：显式 > scope 推导 > NULL（让列 DEFAULT 兜底到 default ws）
    // 必须显式写入对的 workspace_id —— ceoWorkspaceGuard 用 mn_runs.workspace_id 做行级
    // 守卫，落到 default ws 会被跨 ws 用户访问时 404（参见 router.ts:119 /runs/:id/stream）
    let workspaceId: string | null = input.workspaceId ?? null;
    if (!workspaceId && input.scopeId) {
      const wsr = await deps.db.query(
        `SELECT workspace_id::text AS workspace_id FROM mn_scopes WHERE id = $1::uuid`,
        [input.scopeId],
      );
      workspaceId = wsr.rows[0]?.workspace_id ?? null;
    }

    const baseCols = '(module, scope_kind, scope_id, axis, state, triggered_by, preset, sub_dims, metadata, target_worker, preferred_worker';
    const baseVals = `('ceo', $1, $2, $3, 'queued', 'manual', 'lite', '{}', $4::jsonb, $5, $5`;
    const params: unknown[] = [
      input.scopeKind ?? 'project',
      input.scopeId ?? null,
      input.axis,
      JSON.stringify(input.metadata ?? {}),
      targetWorker,
    ];
    let sql: string;
    if (workspaceId) {
      params.push(workspaceId);
      sql = `INSERT INTO mn_runs ${baseCols}, workspace_id) VALUES ${baseVals}, $6) RETURNING id::text`;
    } else {
      // 没解析到 ws → 不显式写列，让 mn_runs.workspace_id DEFAULT (default ws) 兜底
      sql = `INSERT INTO mn_runs ${baseCols}) VALUES ${baseVals}) RETURNING id::text`;
    }
    const r = await deps.db.query(sql, params);
    return { ok: true, runId: r.rows[0]?.id };
  } catch (e) {
    console.warn('[enqueueCeoRun] failed:', (e as Error).message);
    return { ok: false };
  }
}

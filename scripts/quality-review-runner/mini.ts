// Mini 的质检入口只处理原批次。连接、任务槽、计费及外发授权均由现有协调器提供。
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';

import { BATCH_ID, WORKSPACE_ID, claimNext, processTicket } from './runner.js';
export { BATCH_ID, WORKSPACE_ID };
const targetWorker = 'laptop-worker';
const model = 'glm-5.3-flash';

export type QualityTicket = {
  kind: 'review' | 'staged'; batchId: string; workspaceId: string; meetingId: string;
  runId: string; owner: string; sourceHash: string; analysisHash: string; inputHash: string; pass?: string;
};
type Query = (sql: string, args?: any[]) => Promise<{ rows: any[]; rowCount: number | null }>;
type LeaseClient = { query: Query; release(error?: any): void };
export type MiniQualityOptions = {
  pool: { query: Query; connect(): Promise<LeaseClient> };
  queue: {
    stats(): { running: number; pending: number; concurrency: number };
    reserveBackground(): null | (() => void);
  };
  instance: string;
  online(): boolean;
  withTicket<T>(ticket: QualityTicket, run: () => Promise<T>): Promise<T>;
  generate(system: string, prompt: string): Promise<string>;
  runStaged(input: { query: Query; runId: string; meetingId: string;
    counter: { input: number; output: number; calls: number; cacheRead: number; cacheWrite: number };
  }): Promise<any>;
  takeBellaUsage(runId: string): any;
  stopFile?: string;
};
export type MiniSession = MiniQualityOptions & {
  owner: string; capacity: number; assetGuard: string;
  guard: typeof permitted; canClaim(): boolean;
};

// 预筛和 FOR UPDATE 均检查本工作区注册、暂停、功能、账号及资产权限。
const visible = (a: string) => `${a}.is_hidden IS NOT TRUE AND ${a}.is_deleted IS NOT TRUE
    AND ${a}.metadata->>'archived' IS DISTINCT FROM 'true' AND ${a}.confidentiality IN ('public','internal')`;
const permitted = (instance: number, delivery?: QualityTicket['kind']) => `
  AND EXISTS (SELECT FROM dispatch_workers d WHERE d.workspace_id=q.workspace_id
    AND d.worker='laptop-worker' AND d.instance=$${instance}::uuid AND NOT paused
    AND 'meeting'=ANY(d.features) AND d.heartbeat>clock_timestamp()-interval '90 seconds')
  AND EXISTS (SELECT FROM kernel_bella_accounts b WHERE b.workspace_id=q.workspace_id AND b.enabled)
  AND EXISTS (SELECT FROM assets a WHERE a.workspace_id=q.workspace_id AND a.id=q.meeting_id::text
    AND ${visible('a')}
    ${delivery ? `AND encode(sha256(convert_to(a.content,'UTF8')),'hex')=q.source_hash
      AND encode(sha256(convert_to(coalesce((a.metadata->'analysis')::text,''),'UTF8')),'hex')=q.analysis_hash` : ''})
  ${delivery === 'review' ? "AND q.input->>'scope'='in_scope'" : ''}
  ${delivery === 'staged' ? `AND EXISTS (SELECT FROM mn_archive_quality.reviews anchor
    WHERE anchor.workspace_id=q.workspace_id AND anchor.batch_id=q.batch_id AND anchor.meeting_id=q.meeting_id
      AND anchor.pass='before' AND anchor.state='done' AND anchor.input->>'scope'='in_scope'
      AND anchor.input_hash=q.review_input_hash AND anchor.source_hash=q.source_hash AND anchor.analysis_hash=q.analysis_hash)` : ''}`;
const pending = `SELECT
  EXISTS (SELECT FROM mn_archive_quality.reviews q
    WHERE q.batch_id=$1 AND q.workspace_id=$2 AND q.pass IN ('before','after')
      AND q.input->>'scope'='in_scope'
      AND (q.state='queued' OR (q.state='running' AND q.lease_until < now()))
      ${permitted(3)}) AS has_review,
  EXISTS (SELECT FROM mn_archive_quality.staged_repairs q
    WHERE q.batch_id=$1 AND q.workspace_id=$2
      AND ((q.state='queued' AND q.attempts<1) OR (q.state='running' AND q.lease_until < now()))
      ${permitted(3)}) AS has_staged`;

export function createMiniQualityRunner(options: MiniQualityOptions) {
  const { pool, queue, instance } = options;
  let stopped = false;
  let active: Promise<void> | undefined;
  const eligible = () => !stopped && options.online() && !(options.stopFile && existsSync(options.stopFile))
    && process.env.WORKER_ID === 'local-mac' && process.env.WORKER_EXCHANGE_TARGET === targetWorker
    && process.env.MN_ARCHIVE_BATCH_ID === BATCH_ID && process.env.MN_STAGED_LLM === 'claude-cli'
    && process.env.MN_STAGED_CLAUDE_MODEL === model;
  const idle = () => {
    const { running, pending } = queue.stats();
    const limit = Number(process.env.MN_QR_CAPACITY ?? 5);
    return Number.isSafeInteger(limit) && limit > 0 && !running && !pending && eligible();
  };

  async function run() {
    if (!idle()) return;
    const result = await pool.query(pending, [BATCH_ID, WORKSPACE_ID, instance]);
    const ready = result.rows[0];
    if (!ready?.has_review && !ready?.has_staged) return;
    if (!idle()) return;
    const release = queue.reserveBackground();
    if (!release) return;
    try {
      if (!eligible()) return;
      const ctx: MiniSession = {
        ...options, owner: 'quality-mini:' + randomUUID(), guard: permitted,
        canClaim: () => eligible() && queue.stats().pending === 0 && queue.stats().running <= 1,
        assetGuard: `AND workspace_id=$2 AND ${visible('assets')}`,
        capacity: Math.min(queue.stats().concurrency, 5, Number(process.env.MN_QR_CAPACITY ?? 5)),
      };
      // 一轮至多一票。优先复检，修复票与原独立入口共用容量锁。
      if (ready.has_review) {
        const row = await claimNext(ctx);
        if (row && row !== 'capacity') await processTicket(row, ctx);
        return;
      }
      const { claimStaged, processStaged } = await import('./staged.js');
      if (!ctx.canClaim()) return;
      const staged = {
        pool, owner: ctx.owner, capacity: ctx.capacity, targetWorker, mini: ctx,
        batchId: BATCH_ID, workspaceId: WORKSPACE_ID, lockText: BATCH_ID + ':quality-capacity',
        leaseSecs: 600, renewSecs: 120, reviewMaxAttempts: 3, log: () => {}, isStopping: () => !eligible(),
        wrapperHost: () => 'bella-openapi.ke.com', requestModel: () => model,
      };
      const row = await claimStaged(staged);
      if (row && row !== 'capacity') await processStaged(staged, row);
    } finally { release(); }
  }

  return {
    tick: () => active ??= run().finally(() => { active = undefined; }),
    async stop() { stopped = true; await active; },
  };
}

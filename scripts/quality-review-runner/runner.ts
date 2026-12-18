// runner.ts — mn_archive_quality.reviews 可续跑领取-审读-写回进程（笔记本私有）
// 只处理 batch_id='20261208-laptop' AND workspace_id='61307c1b-...'。
// 纪律：日志/usage 只含 id、计数、状态码；绝不输出原文、prompt、模型原文回执、凭证。
// 停止：touch ~/worker/quality-review-runner/STOP（或内容为 immediate → 释放租约即退）。

import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { MiniSession, QualityTicket } from './mini.js';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  buildChunkUserPrompt, buildMergeUserPrompt, buildRepairUserPrompt, buildSystemPrompt, chunkLines,
  locateEvidence, numberedBlock, parseModelJson, splitLines, validateResultShape,
} from './lib.js';

// ---- 配置 ----
export const BATCH_ID = '20261208-laptop';
export const WORKSPACE_ID = '61307c1b-f493-45d2-803d-1250ad26c14c';
const TARGET_WORKER = 'laptop-worker';
const CAPACITY = Number(process.env.MN_QR_CAPACITY ?? 5);
const CONCURRENCY = Number(process.env.MN_QR_CONCURRENCY ?? 2);
const IDLE_POLL_MS = Number(process.env.MN_QR_IDLE_POLL_MS ?? 60_000);
const LEASE_SECS = Number(process.env.MN_QR_LEASE_SECS ?? 600);
const RENEW_SECS = Number(process.env.MN_QR_RENEW_SECS ?? 120);
const MAX_ATTEMPTS = Number(process.env.MN_QR_MAX_ATTEMPTS ?? 3);
const SINGLE_PASS_MAX_CHARS = Number(process.env.MN_QR_SINGLE_PASS_CHARS ?? 60_000);
const CHUNK_MAX_CHARS = Number(process.env.MN_QR_CHUNK_CHARS ?? 40_000);
const OWNER = `quality-review-runner@${process.env.HOST ?? 'laptop'}:${process.pid}`;
const RUNNER_DIR = join(homedir(), 'worker', 'quality-review-runner');
const STOP_FILE = join(RUNNER_DIR, 'STOP');
const TABLE = 'mn_archive_quality.reviews';
const LOCK_TEXT = `${BATCH_ID}:quality-capacity`;

// 只有直接运行的旧入口会初始化笔记本配置、驱动和连接池。
let standalone: Awaited<ReturnType<typeof initStandalone>>;
async function initStandalone() {
  // ---- 仅复用 worker 项目的 provider 与归档批次上下文（不改动其源文件） ----
  const API_ROOT = '/Users/scubiry/worker/content-pipeline/api';
  const apiReq = createRequire(`${API_ROOT}/package.json`);
  const { Pool, Client } = apiReq('pg');

  // ---- 57P01 守卫（事故根因修复，2026-12-09）----
  // 服务端 pg_terminate_backend/admin 终止（FATAL 57P01）到达时，pg Client 会 emit 'error'。
  // pg-pool 在交付 client 时移除自己的 idleListener：被取用且此刻无活跃查询的 client
  // （如票据事务 client 在模型调用期间闲置数分钟）没有任何监听 → 未处理 'error' 事件 → 进程 exit 1。
  // 此补丁在连接建立前给每个 Client 挂日志型守卫（不吞错误：活跃查询的 promise 照常 reject，
  // 由票内 catch 按 lease-lost/CAS 语义收尾）；对已死的 client 后续查询会正常报错并走既有错误路径。
  const origClientConnect = Client.prototype.connect as unknown as (...a: unknown[]) => unknown;
  (Client.prototype as unknown as { connect: unknown }).connect = function (this: { on(event: string, cb: (e: Error) => void): void }, ...a: unknown[]) {
    try {
      if (typeof (this as unknown as { listenerCount?: (s: string) => number }).listenerCount === 'function'
          && (this as unknown as { listenerCount(s: string): number }).listenerCount('error') === 0) {
        this.on('error', (e: Error) => {
          try {
            console.log(`${new Date().toISOString()} db-client-error code=${(e as unknown as { code?: string }).code ?? 'N/A'} msg=${String(e?.message ?? '').replace(/\s+/g, ' ').slice(0, 120)}`);
          } catch { /* ignore */ }
        });
      }
    } catch { /* ignore */ }
    return origClientConnect.apply(this, a);
  };
  const { ClaudeCliLLMProvider } = await import(`${API_ROOT}/src/providers/claudeCliLlm.ts`);
  const {
    ARCHIVE_PRIMARY_MODEL, withRunArchive, takeBellaUsage,
  } = await import(`${API_ROOT}/src/lib/archiveBatch.ts`);

  // 批次降级政策所需 env（与 worker 项目语义一致）
  process.env.MN_ARCHIVE_BATCH_ID = BATCH_ID;
  process.env.MN_STAGED_CLAUDE_MODEL = process.env.MN_STAGED_CLAUDE_MODEL ?? ARCHIVE_PRIMARY_MODEL;
  process.env.CLAUDE_CLI_BIN = '/Users/scubiry/worker/claude-cli-wrapper.sh';

  // ---- 数据库（只取 DB_* 键，避免把 worker.env 的网关变量带进本进程） ----
  function loadDbEnv() {
    const env: Record<string, string> = {};
    for (const line of readFileSync('/Users/scubiry/worker/worker.env', 'utf-8').split('\n')) {
      const m = line.match(/^([A-Z_0-9]+)=(.*)$/);
      if (m) env[m[1]] = m[2].trim();
    }
    return env;
  }
  const dbEnv = loadDbEnv();
  const pool = new Pool({
    host: dbEnv.DB_HOST, port: Number(dbEnv.DB_PORT), database: dbEnv.DB_NAME,
    user: dbEnv.DB_USER, password: dbEnv.DB_PASSWORD,
    max: Number(process.env.MN_QR_POOL_MAX ?? 8),
    // 办公室出口链路 RTT 约 290ms：新建连接 3–5s、偶发 12–20s（2026-12-14 实测），15s 会误判超时
    connectionTimeoutMillis: Number(process.env.MN_QR_CONN_TIMEOUT_MS ?? 60_000),
    // 空闲连接不回收，避免每轮轮询都重新握手
    idleTimeoutMillis: 0,
  });
  // 池级守卫：pg-pool 对空闲 client 的错误会 pool.emit('error')，Pool 上无监听同样会崩进程
  pool.on('error', (e: Error) => {
    try {
      console.log(`${new Date().toISOString()} db-pool-error code=${(e as unknown as { code?: string }).code ?? 'N/A'} msg=${String(e?.message ?? '').replace(/\s+/g, ' ').slice(0, 120)}`);
    } catch { /* ignore */ }
  });

  return { pool, provider: new ClaudeCliLLMProvider(), withRunArchive, takeBellaUsage };
}

/** 真实 wrapper host：来源是 claude-cli-wrapper.sh 读取的 ~/.claude/settings.json（host 而已，无凭证） */
function wrapperHost(): string {
  try {
    const s = JSON.parse(readFileSync(join(homedir(), '.claude', 'settings.json'), 'utf-8'));
    return new URL(String(s?.env?.ANTHROPIC_BASE_URL ?? '')).host;
  } catch { return 'unknown'; }
}

let stopping = false;
let immediate = false;
function checkStop() {
  try {
    if (existsSync(STOP_FILE)) {
      stopping = true;
      const c = readFileSync(STOP_FILE, 'utf-8').trim().toLowerCase();
      if (c === 'immediate') immediate = true;
    }
  } catch { /* ignore */ }
}

function log(msg: string) {
  // 内容安全：只允许 id/计数/状态码/错误码
  console.log(`${new Date().toISOString()} ${msg}`);
}

interface ClaimedRow {
  batch_id: string; meeting_id: string; pass: string; input_hash: string;
  source_hash: string; analysis_hash: string; attempts: number; input: any;
}

export async function claimNext(mini?: MiniSession): Promise<ClaimedRow | 'capacity' | null> {
  const { pool } = mini ?? standalone;
  const capacityLimit = mini?.capacity ?? CAPACITY;
  const c = await pool.connect();
  let cErr: unknown; // 57P01/连接终止时该 client 已失效，不可放回可租池
  try {
    await c.query('BEGIN');
    const lock = await c.query(
      `SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS got`, [LOCK_TEXT]);
    if (!lock.rows[0].got) { await c.query('ROLLBACK'); return null; }
    // 容量 = CAP - 本批 laptop-worker 的 queued/running staged - 本表有效 running 租约
    const staged = await c.query(
      `SELECT count(*)::int AS n FROM mn_runs
       WHERE metadata->>'archiveBatchId' = $1 AND target_worker = $2 AND state IN ('queued','running')
       ${mini ? 'AND workspace_id=$3' : ''}`,
      [BATCH_ID, TARGET_WORKER, ...(mini ? [WORKSPACE_ID] : [])]);
    const leases = await c.query(
      `SELECT count(*)::int AS n FROM ${TABLE}
       WHERE batch_id = $1 AND workspace_id = $2 AND state = 'running' AND lease_until > now()`,
      [BATCH_ID, WORKSPACE_ID]);
    // staged 修复队列优先：审读容量扣除 staged 在跑与排队占位（上限 CAPACITY）
    const stagedRepairs = await c.query(
      `SELECT count(*) FILTER (WHERE state = 'running' AND lease_until > now()) AS active,
              count(*) FILTER (WHERE state = 'queued') AS queued
       FROM mn_archive_quality.staged_repairs
       WHERE batch_id = $1 AND workspace_id = $2`,
      [BATCH_ID, WORKSPACE_ID]);
    // staged 占用只按在跑数预留（staged 串行单篇）：排队不预留，避免审读 4 槽长期闲置；
    // staged 领取不受此预留影响，完成一篇后即可抢占空闲槽
    const stagedHold = Math.min(Number(stagedRepairs.rows[0].active), capacityLimit);
    const capacity = capacityLimit - staged.rows[0].n - leases.rows[0].n - stagedHold;
    if (!(capacity > 0)) { await c.query('ROLLBACK'); return 'capacity'; }
    // fail-safe：耗尽重试次数的滞留行收敛为 failed
    await c.query(
      `UPDATE ${TABLE} q SET state='failed',
         error_code = COALESCE(error_code, 'attempts_exhausted'), updated_at = now()
       WHERE batch_id=$1 AND workspace_id=$2 AND COALESCE(attempts,0) >= $3
         AND (state='queued' OR (state='running' AND lease_until < now()))
         ${mini ? "AND q.pass IN ('before','after') AND q.input->>'scope'='in_scope' " + mini.guard(4) : ''}`,
      [BATCH_ID, WORKSPACE_ID, MAX_ATTEMPTS, ...(mini ? [mini.instance] : [])]);
    // 领取：after 优先；续收过期租约；FOR UPDATE SKIP LOCKED
    // 注意：主机 DDL 无 attempts 默认值，NULL 视为 0
    const q = await c.query(
      `WITH cand AS (
         SELECT batch_id, meeting_id, pass, input_hash
         FROM ${TABLE} q
         WHERE batch_id=$1 AND workspace_id=$2 AND COALESCE(attempts,0) < $3
           AND (state='queued' OR (state='running' AND lease_until < now()))
           ${mini ? "AND q.pass IN ('before','after') AND q.input->>'scope'='in_scope' " + mini.guard(6) : ''}
         ORDER BY (pass='after') DESC, meeting_id ASC, pass ASC
         FOR UPDATE SKIP LOCKED LIMIT 1
       )
       UPDATE ${TABLE} r SET state='running', lease_owner=$4,
         lease_until = now() + make_interval(secs => $5),
         attempts = COALESCE(r.attempts,0) + 1, updated_at = now()
       FROM cand
       WHERE r.workspace_id=$2 AND r.batch_id=cand.batch_id AND r.meeting_id=cand.meeting_id
         AND r.pass=cand.pass AND r.input_hash=cand.input_hash
       RETURNING r.batch_id, r.meeting_id, r.pass, r.input_hash,
                 r.source_hash, r.analysis_hash, r.attempts, r.input`,
      [BATCH_ID, WORKSPACE_ID, MAX_ATTEMPTS, mini?.owner ?? OWNER, LEASE_SECS, ...(mini ? [mini.instance] : [])]);
    if (mini && !mini.canClaim()) { await c.query('ROLLBACK'); return null; }
    await c.query('COMMIT');
    return (q.rows[0] as ClaimedRow) ?? null;
  } catch (e) {
    cErr = e; // 失败标记：finally 里 release(error) 直接丢弃该 client（覆盖错误已触发的情况）
    try { await c.query('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  } finally {
    c.release(cErr); // 成功路径 cErr=undefined 等价 release()
  }
}

/** 校验源哈希：与工单不等 → state='stale'。返回 {ok, content, lineCount} 或 null */
async function fetchSource(row: ClaimedRow, mini?: MiniSession): Promise<{ content: string; lineCount: number } | null> {
  const r = await (mini ?? standalone).pool.query(
    `SELECT content,
            encode(sha256(convert_to(content, 'UTF8')), 'hex') AS sh,
            encode(sha256(convert_to(coalesce((metadata->'analysis')::text, ''), 'UTF8')), 'hex') AS ah
     FROM assets WHERE id = $1 ${mini ? mini.assetGuard : ''}`,
    [row.meeting_id, ...(mini ? [WORKSPACE_ID] : [])]);
  if (r.rowCount === 0) return null;
  const { content, sh, ah } = r.rows[0];
  if (String(sh) !== String(row.source_hash).trim().toLowerCase()
    || String(ah) !== String(row.analysis_hash).trim().toLowerCase()) {
    return null;
  }
  return { content: String(content), lineCount: splitLines(String(content)).length };
}

async function renewLeaseLoop(row: ClaimedRow, lost: { v: boolean }, mini?: MiniSession): Promise<NodeJS.Timeout> {
  const t = setInterval(async () => {
    try {
      const r = await (mini ?? standalone).pool.query(
        `UPDATE ${TABLE} SET lease_until = now() + make_interval(secs => $5), updated_at = now()
         WHERE batch_id=$1 AND meeting_id=$2 AND pass=$3 AND input_hash=$4
           AND state='running' AND lease_owner=$6
           ${mini ? 'AND workspace_id=$7 AND lease_until>clock_timestamp()' : ''}`,
        [row.batch_id, row.meeting_id, row.pass, row.input_hash, LEASE_SECS, mini?.owner ?? OWNER, ...(mini ? [WORKSPACE_ID] : [])]);
      if (r.rowCount === 0) {
        lost.v = true;
        if (!mini) log(`lease-lost meeting=${row.meeting_id} pass=${row.pass}`);
      }
    } catch (e) {
      if (mini) lost.v = true;
      else log(`lease-renew-error meeting=${row.meeting_id} err=${(e as Error).message.slice(0, 120)}`);
    }
  }, RENEW_SECS * 1000);
  t.unref();
  return t;
}

/** CAS 交付/回退（只写本表本行自己的字段） */
async function casWrite(row: ClaimedRow, set: string, params: any[], mini?: MiniSession, delivery = false): Promise<boolean> {
  const i = 6 + params.length;
  const r = await (mini ?? standalone).pool.query(
    `UPDATE ${TABLE} q SET ${set}, updated_at = now()
     WHERE batch_id=$1 AND meeting_id=$2 AND pass=$3 AND input_hash=$4
       AND state='running' AND lease_owner=$5
       ${mini ? `AND workspace_id=$${i} AND source_hash=$${i+1} AND analysis_hash=$${i+2}
                AND lease_until>clock_timestamp()` : ''}
       ${mini && delivery ? mini.guard(i+3, 'review') : ''}`,
    [row.batch_id, row.meeting_id, row.pass, row.input_hash, mini?.owner ?? OWNER, ...params,
      ...(mini ? [WORKSPACE_ID, row.source_hash, row.analysis_hash] : []), ...(mini && delivery ? [mini.instance] : [])]);
  return r.rowCount === 1;
}

async function releaseLease(row: ClaimedRow, errorCode: string, mini?: MiniSession): Promise<void> {
  const attempts = row.attempts ?? 0;
  const ok = await casWrite(row,
    `state = CASE WHEN $6::int >= $7::int THEN 'failed' ELSE 'queued' END,
     error_code = $8, lease_owner = NULL, lease_until = NULL`,
    [attempts, MAX_ATTEMPTS, errorCode], mini);
  if (!ok && !mini) log(`release-cas-failed meeting=${row.meeting_id} pass=${row.pass}`);
}

// ---- 模型调用（经 ClaudeCliLLMProvider + wrapper；usage 只取计数） ----

interface ModelStats { models: Record<string, number>; fallback429: number; fallback529: number; receiptsMissing: boolean }

async function callModel(runId: string, system: string, user: string, stats: ModelStats,
  mini?: MiniSession, ticket?: QualityTicket): Promise<string> {
  const content = mini && ticket
    ? await mini.withTicket(ticket, () => mini.generate(system, user))
    : await standalone.withRunArchive({ runId, archiveBatchId: BATCH_ID }, async () => {
        const res = await standalone.provider.generate(user, {
          model: process.env.MN_STAGED_CLAUDE_MODEL,
          systemPrompt: system,
          responseFormat: 'json',
        });
        return res.content;
      });
  // 从批次上下文取走本 run 的计数审计（host 由 wrapper/settings.json 提供，不取父进程 env）
  const u = (mini ?? standalone).takeBellaUsage(runId);
  if (u) {
    stats.fallback429 += u.fallback429;
    stats.fallback529 += u.fallback529;
    for (const [m, n] of Object.entries(u.models)) stats.models[m] = (stats.models[m] ?? 0) + Number(n);
    if (Object.keys(u.models).length === 0) stats.receiptsMissing = true;
  } else {
    stats.receiptsMissing = true;
  }
  return String(content);
}

function usagePayload(stats: ModelStats, calls: number, mini?: MiniSession) {
  return {
    host: mini ? 'bella-openapi.ke.com' : wrapperHost(),
    hostSource: mini ? 'exchange' : 'wrapper(settings.json)',
    models: stats.models,
    calls,
    fallback429: stats.fallback429,
    fallback529: stats.fallback529,
    receiptsMissing: stats.receiptsMissing,
    requestModel: process.env.MN_STAGED_CLAUDE_MODEL,
  };
}

// ---- 单票处理 ----
export async function processTicket(row: ClaimedRow, mini?: MiniSession): Promise<void> {
  const tag = `meeting=${row.meeting_id} pass=${row.pass}`;
  const lost = { v: false };
  const renew = await renewLeaseLoop(row, lost, mini);
  const runId = mini ? randomUUID() : `qreview:${row.meeting_id}:${row.pass}`;
  const ticket: QualityTicket | undefined = mini && {
    kind: 'review', batchId: BATCH_ID, workspaceId: WORKSPACE_ID, meetingId: row.meeting_id,
    runId, owner: mini.owner, sourceHash: row.source_hash, analysisHash: row.analysis_hash,
    inputHash: row.input_hash, pass: row.pass,
  };
  const stats: ModelStats = { models: {}, fallback429: 0, fallback529: 0, receiptsMissing: false };
  let calls = 0;
  try {
    const src = await fetchSource(row, mini);
    if (!src) {
      const ok = await casWrite(row, `state='stale', error_code='hash_or_asset_mismatch', result=NULL, lease_owner=NULL, lease_until=NULL`, [], mini);
      if (!mini) log(`${tag} stale written=${ok}`);
      return;
    }
    const lines = splitLines(src.content);
    const metaJson = JSON.stringify({
      title: row.input?.title ?? null,
      scope: row.input?.scope ?? null,
      screen: row.input?.screen ?? null,
      participants: row.input?.participants ?? null,
      personNames: row.input?.personNames ?? null,
      reviews: row.input?.reviews ?? null,
      tensions: row.input?.tensions ?? null,
      analysis: row.input?.analysis ?? null,
      topics: row.input?.topics ?? null,
      visible: row.input?.visible ?? null,
    });

    let result: any | null = null;
    let chunkFindings: any[] | null = null;
    let repaired = false;
    const numberedAll = numberedBlock(lines, 1);
    if (numberedAll.length <= SINGLE_PASS_MAX_CHARS) {
      const sys = buildSystemPrompt('full', lines.length);
      const user = buildChunkUserPrompt(row.input, metaJson, numberedAll, 1, lines.length);
      calls++;
      const out = await callModel(runId, sys, user, stats, mini, ticket);
      const j = parseModelJson(out);
      if (!j) throw Object.assign(new Error('model output not valid JSON'), { code: 'bad_json' });
      result = j;
      result.coverage = { lineCount: lines.length, segments: 1, complete: true };
    } else {
      // 分段全文审读 + 合并裁定
      const segs = chunkLines(lines, CHUNK_MAX_CHARS);
      chunkFindings = [];
      for (let i = 0; i < segs.length; i++) {
        if (lost.v) throw Object.assign(new Error('lease lost mid-run'), { code: 'lease_lost' });
        const seg = segs[i];
        const start = seg.start, end = seg.start + seg.lines.length - 1;
        const sys = buildSystemPrompt('chunk', lines.length);
        const user = buildChunkUserPrompt(row.input, metaJson, numberedBlock(seg.lines, start), start, end);
        calls++;
        const out = await callModel(runId, sys, user, stats, mini, ticket);
        const j = parseModelJson(out);
        if (!j) throw Object.assign(new Error(`chunk ${i + 1}/${segs.length} not valid JSON`), { code: 'bad_json' });
        chunkFindings.push(j);
      }
      const sys = buildSystemPrompt('merge', lines.length);
      const user = buildMergeUserPrompt(row.input, metaJson, chunkFindings, lines.length, segs.length);
      calls++;
      const out = await callModel(runId, sys, user, stats, mini, ticket);
      const j = parseModelJson(out);
      if (!j) throw Object.assign(new Error(`merge output not valid JSON [segments=${segs.length}]`), { code: 'bad_json' });
      result = j;
      result.coverage = { lineCount: lines.length, segments: segs.length, complete: true };
    }

    if (lost.v) throw Object.assign(new Error('lease lost before delivery'), { code: 'lease_lost' });

    // 结构校验（诊断只含字段路径与分段号，不含任何内容）；
    // schema_invalid 时做一次有界结构修复：只补缺失字段、禁止新增引文/行号，
    // 修复后仍走同一结构校验 + 证据定位验收门，不降低验收标准。
    const shapeErrs = validateResultShape(result);
    if (shapeErrs.length > 0) {
      const segsN = result?.coverage?.segments ?? 1;
      const sys = buildSystemPrompt('merge', lines.length);
      const user = buildRepairUserPrompt(row.input, metaJson, chunkFindings, result,
        shapeErrs.slice(0, 12), lines.length, segsN);
      calls++;
      repaired = true;
      const out = await callModel(runId, sys, user, stats, mini, ticket);
      const j = parseModelJson(out);
      if (!j) throw Object.assign(new Error(`schema invalid (repair output not JSON) [segments=${segsN}]`), { code: 'schema_invalid' });
      const shapeErrs2 = validateResultShape(j);
      if (shapeErrs2.length > 0) {
        throw Object.assign(new Error(`schema invalid after repair: ${shapeErrs2.slice(0, 6).join(', ')} [segments=${segsN}]`), { code: 'schema_invalid' });
      }
      result = j;
    }
    const ev = locateEvidence(result, lines);
    if (!ev.ok) {
      throw Object.assign(new Error(`evidence mismatch: ${ev.problems.slice(0, 6).join(', ')}`), { code: 'evidence_mismatch' });
    }
    const finalResult = ev.result;
    finalResult.coverage.complete = true;
    finalResult.coverage.lineCount = lines.length;

    const delivered = await casWrite(row,
      `state='done', result=$6::jsonb, usage=$7::jsonb, error_code=NULL, lease_owner=NULL, lease_until=NULL`,
      [JSON.stringify(finalResult), JSON.stringify(usagePayload(stats, calls, mini))], mini, true);
    if (!mini) log(`${tag} done=${delivered} calls=${calls} models=${JSON.stringify(stats.models)} relocated=${ev.relocated} lines=${lines.length} chunks=${finalResult.coverage.segments} repaired=${repaired ? 1 : 0}${stats.fallback429 || stats.fallback529 ? ` fallback429=${stats.fallback429} fallback529=${stats.fallback529}` : ''}${stats.receiptsMissing ? ' receiptsMissing=true' : ''}`);
    if (!mini && !delivered) log(`${tag} CAS missed — result discarded (lease lost)`);
  } catch (e: any) {
    const code = mini && !['bad_json', 'schema_invalid', 'evidence_mismatch', 'lease_lost'].includes(e?.code)
      ? 'model_error' : String(e?.code ?? 'model_error');
    if (!mini) log(`${tag} error code=${code} err=${String(e?.message ?? e).replace(/[^\x20-\x7e一-鿿]/g, ' ').slice(0, 160)}`);
    if (code === 'lease_lost') {
      if (!mini) log(`${tag} lease lost — not writing`);
      return;
    }
    await releaseLease(row, code, mini).catch(() => { if (!mini) log(`${tag} release failed`); });
  } finally {
    clearInterval(renew);
    (mini ?? standalone).takeBellaUsage(runId); // 兜底清计数，防内存累积
  }
}

// ---- 主循环 ----
async function workerLoop(id: number): Promise<void> {
  for (;;) {
    checkStop();
    if (stopping) return; // 停止后不再领取新票；当前票已在顺序流程中处理完
    try {
      const c = await claimNext();
      if (c === 'capacity') {
        await sleep(15_000);
        continue;
      }
      if (!c) {
        if (stopping) return;
        await sleep(IDLE_POLL_MS + Math.floor(Math.random() * 10_000));
        continue;
      }
      log(`claimed w${id} meeting=${c.meeting_id} pass=${c.pass} attempts=${c.attempts}`);
      await processTicket(c);
    } catch (e: any) {
      log(`w${id} loop-error err=${String(e?.message ?? e).replace(/[^\x20-\x7e一-鿿]/g, ' ').slice(0, 160)}`);
      await sleep(20_000);
    }
  }
}

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

async function main() {
  standalone = await initStandalone();
  const { pool } = standalone;
  log(`start owner=${OWNER} batch=${BATCH_ID} capacity=${CAPACITY} concurrency=${CONCURRENCY}`);
  checkStop(); // 启动即检查 STOP，避免 staged 首轮领取竞态
  const { startStagedLoop } = await import('./staged.js');
  const stagedLoop = startStagedLoop({
    pool, log, isStopping: () => stopping, owner: OWNER,
    batchId: BATCH_ID, workspaceId: WORKSPACE_ID, targetWorker: TARGET_WORKER,
    capacity: CAPACITY, lockText: LOCK_TEXT, leaseSecs: LEASE_SECS, renewSecs: RENEW_SECS,
    stagedConcurrency: Number(process.env.MN_QR_STAGED_CONCURRENCY ?? CAPACITY),
    reviewMaxAttempts: MAX_ATTEMPTS,
    checkStop,
    wrapperHost, requestModel: () => process.env.MN_STAGED_CLAUDE_MODEL,
  });
  const workers = Array.from({ length: CONCURRENCY }, (_, i) => workerLoop(i));
  await Promise.all([...workers, stagedLoop]);
  log(`stopped gracefully`);
  process.exit(0);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  void main().catch(() => { log('startup failed'); process.exit(1); });
}

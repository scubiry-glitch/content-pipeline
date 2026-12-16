import { databaseReady } from '../../../kernel/operations/readiness.js';
// runs/workerDiagnostics.ts — MN_WORKER_ONLY 执行器的 localhost-only 诊断端点 + 并发热更新
//
// 背景（2026-12-08）：laptop-worker 以 MN_WORKER_ONLY=true 跑（无 HTTP），主控要验证
// /meeting-notes/runs/_diagnostics 的 queue.concurrency 与 worker 路由只能查 API 进程
// （在远端主机，内存队列不同）。这里在 worker 进程本地起一个 127.0.0.1-only 的极简
// 诊断服务：响应里只有 run id / 计数 / 并发 / worker 路由，无正文、无密钥。
//
//   GET /health                                → {ok, workerId, mode, pid}
//   GET /meeting-notes/runs/_diagnostics       → RunEngine.getDiagnostics() + 并发/批次配置快照
//
// 端口：只认 MN_WORKER_DIAG_PORT（默认 3100），不沿用 PORT——那是 API 的端口。同机运行时若按 PORT
// 监听 127.0.0.1，会把 API 的本机回环流量全部截走（2026-12-10 生产事故，见 config/workerDiagnosticsPort.ts）。
//
// 并发热更新：每 15s 读 MN_RUN_CONCURRENCY_FILE（默认 ~/worker/.mn-run-concurrency），
// 文件内容为 1..16 整数且与当前不同 → runEngine.setRunConcurrency(n)。
// 这样改并发不需要重启 worker（持久配置仍以 MN_RUN_CONCURRENCY env 为准）。

import Fastify from 'fastify';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RunEngine } from './runEngine.js';
import { RunQueue } from './runQueue.js';
import { configuredArchiveBatchId, archiveLatchSwitched } from '../../../lib/archiveBatch.js';
import { resolveWorkerDiagnosticsPort } from '../../../config/workerDiagnosticsPort.js';

export interface WorkerDiagnosticsOpts {
  runEngine: RunEngine;
  /** api/.env 解析出的初始并发（MN_RUN_CONCURRENCY） */
  envConcurrency: number;
  /** 这里没有 port：端口只来自 config/workerDiagnosticsPort（MN_WORKER_DIAG_PORT，默认 3100）。 */
  host?: string;
}

export function startWorkerDiagnosticsServer(opts: WorkerDiagnosticsOpts): void {
  const port = resolveWorkerDiagnosticsPort().port;
  const host = opts.host ?? '127.0.0.1';
  const app = Fastify({ logger: false });

  let probe: Promise<boolean> | undefined;
  app.get('/health', async (_request,reply) => {
    const ok = await (probe ??= databaseReady(()=>opts.runEngine.probeDatabase()).finally(()=>{probe=undefined;}));
    if (!ok) reply.code(503);
    return {ok, database:ok?'ready':'unavailable',mode:'worker-only',workerId:process.env.WORKER_ID ?? null,pid:process.pid};
  });

  app.get('/meeting-notes/runs/_diagnostics', async () => {
    const diag = await opts.runEngine.getDiagnostics();
    const latch = archiveLatchSwitched();
    return {
      ...diag,
      workerMode: 'worker-only',
      concurrencyConfig: {
        env: opts.envConcurrency,
        envSource: 'MN_RUN_CONCURRENCY',
        fileOverride: readConcurrencyFile(),
        fileSource: process.env.MN_RUN_CONCURRENCY_FILE?.trim()
          || join(homedir(), 'worker', '.mn-run-concurrency'),
      },
      archiveBatch: {
        configuredBatchId: configuredArchiveBatchId() || null,
        latchSwitched: latch,
      },
    };
  });

  app.listen({ port, host }).then(
    () => console.log(`[WorkerDiagnostics] listening on http://${host}:${port} (localhost-only, no secrets)`),
    (e) => console.warn(`[WorkerDiagnostics] listen failed on ${host}:${port}:`, (e as Error).message),
  );
}

/** 读并发覆盖文件；不存在 / 内容非法 → null（不改并发） */
export function readConcurrencyFile(): number | null {
  const p = String(process.env.MN_RUN_CONCURRENCY_FILE ?? '').trim()
    || join(homedir(), 'worker', '.mn-run-concurrency');
  try {
    if (!existsSync(p)) return null;
    const n = parseInt(readFileSync(p, 'utf-8').trim(), 10);
    if (!Number.isFinite(n)) return null;
    return Math.max(1, Math.min(16, n));
  } catch {
    return null;
  }
}

/** 每 15s 检查覆盖文件 → 热更新并发（无需重启 worker） */
export function startConcurrencyFileSync(runEngine: RunEngine, intervalMs = 15_000): void {
  let applied = RunQueue.concurrencyFromEnv();
  const tick = () => {
    const want = readConcurrencyFile();
    if (want !== null && want !== applied) {
      applied = want;
      try {
        runEngine.setRunConcurrency(want);
      } catch (e) {
        console.warn('[WorkerDiagnostics] setRunConcurrency failed:', (e as Error).message);
      }
    }
  };
  const timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  console.log(`[WorkerDiagnostics] concurrency file watch started (${process.env.MN_RUN_CONCURRENCY_FILE?.trim() || join(homedir(), 'worker', '.mn-run-concurrency')})`);
}

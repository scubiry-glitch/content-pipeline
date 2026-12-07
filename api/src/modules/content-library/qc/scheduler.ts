// qc/scheduler.ts — 每日自动运行 7 维 pipelineQC（ADR-006 P5.4）
// 默认每天 04:15（服务器本地时区，Sydney）；QC_DAILY=0 关闭；QC_DAILY_CRON 可改时间。
import cron from 'node-cron';
import type { DatabaseAdapter } from '../types.js';
import { runPipelineQcAll } from './runner.js';

export const DEFAULT_QC_CRON = '15 4 * * *';

export function qcDailyEnabled(): boolean {
  return process.env.QC_DAILY !== '0';
}

export function startPipelineQcScheduler(db: DatabaseAdapter, log: (msg: string) => void = console.log) {
  if (!qcDailyEnabled()) {
    log('🩺 pipelineQC 每日体检已关闭（QC_DAILY=0）');
    return { stop() {}, runNow: () => runPipelineQcAll(db) };
  }
  const expr = process.env.QC_DAILY_CRON || DEFAULT_QC_CRON;
  if (!cron.validate(expr)) throw new Error(`QC_DAILY_CRON 不合法：${expr}`);
  const task = cron.schedule(expr, async () => {
    try {
      const res = await runPipelineQcAll(db);
      log(`🩺 pipelineQC 完成：${res.length} 个工作区，失败 ${res.filter((r) => r.status === 'error').length}`);
    } catch (err) {
      log(`🩺 pipelineQC 运行失败：${(err as Error).message}`);
    }
  });
  log(`🩺 pipelineQC 每日体检已启动（${expr}）`);
  return { stop: () => task.stop(), runNow: () => runPipelineQcAll(db) };
}

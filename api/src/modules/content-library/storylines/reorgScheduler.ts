// ADR-006 阶段 2a：故事线重整每日定时。默认 04:45（服务器本地时区，Sydney），排在 04:00 会议卫生、04:15 体检之后。
// 关闭：STORYLINE_REORG_DAILY=0（由 jobs/registry.ts 的 enabled 判断）。
import { recordStorylineGrowth } from './recordGrowth.js';
import cron from 'node-cron';
import type { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { runRecordedReorg, type ReorgTrigger } from './reorgJob.js';

export const DEFAULT_REORG_CRON = '45 4 * * *';

export interface ReorgSchedulerDeps {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: { id: string }[] }>;
  withWorkspace: typeof withWorkspaceTx;
  logError: (err: unknown, msg: string) => void;
  /** 测试注入 */
  run?: (ws: string, trigger: ReorgTrigger, tx: typeof withWorkspaceTx) => Promise<unknown>;
  /** 重整之后接着做的事（阶段 2b：刷新分组建议）；由 jobs/registry.ts 注入，本模块不依赖会议模块 */
  after?: () => Promise<unknown>;
}

export async function runReorgAll(deps: ReorgSchedulerDeps) {
  const run = deps.run ?? runRecordedReorg;
  const { rows } = await deps.query('SELECT id::text AS id FROM workspaces ORDER BY id');
  let failed = 0;
  for (const { id } of rows) {
    let workspaceFailed = false;
    // 补记漏投、撤回与恢复，和快照及分组建议分别提交。单项失败不阻塞其余任务。
    try {
      await deps.withWorkspace(id, db => recordStorylineGrowth(db, id));
    } catch (err) {
      workspaceFailed = true;
      deps.logError(err, `[storyline-growth] 工作区 ${id} 夜间补偿失败`);
    }
    try {
      await run(id, 'cron', deps.withWorkspace);
    } catch (err) {
      workspaceFailed = true;
      deps.logError(err, `[storyline-reorg] 工作区 ${id} 重整失败`);
    }
    if (workspaceFailed) failed += 1;
  }
  return { workspaces: rows.length, failed };
}

export function startStorylineReorgScheduler(deps: ReorgSchedulerDeps, expr = DEFAULT_REORG_CRON) {
  if (!cron.validate(expr)) throw new Error(`故事线重整 cron 不合法：${expr}`);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runReorgAll(deps);
    } catch (err) {
      deps.logError(err, '[storyline-reorg] 每日重整失败');
    }
    try {
      await deps.after?.();
    } catch (err) {
      deps.logError(err, '[storyline-reorg] 重整之后的任务失败');
    } finally {
      running = false;
    }
  };
  const task = cron.schedule(expr, tick);
  return { stop: () => task.stop(), runNow: tick };
}

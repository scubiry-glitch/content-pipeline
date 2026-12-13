import { generateMomentArt, momentKinds } from './art.js';
import { draftMoment } from './draft.js';
import { saveMoment } from './repository.js';
import { loadMomentSources } from './sources.js';
import type { MomentDb } from './types.js';

export type MomentTransaction = <T>(workspaceId: string, fn: (db: MomentDb) => Promise<T>) => Promise<T>;
type WorkerOptions = {
  query: MomentDb['query'];
  withWorkspaceTx: MomentTransaction;
  env: NodeJS.ProcessEnv;
  log?: (message: string) => void;
};

export function runMomentBatch(tx: MomentTransaction, workspaceId: string) {
  return tx(workspaceId, async db => {
    const { rows: [row] } = await db.query(
      "SELECT pg_try_advisory_xact_lock(hashtextextended('source-moments:' || $1, 0)) AS locked",
      [workspaceId],
    );
    if (!row?.locked) return 0;
    const sources = await loadMomentSources(db, workspaceId, 8);
    let selected = 0;
    for (const source of sources) {
      const draft = draftMoment(source.passages);
      await saveMoment(db, workspaceId, source, draft);
      if (draft) selected++;
    }
    return selected;
  });
}

// No schema creation on the laptop. Missing tables leave the task idle until the API's migration.
export function startMomentWorker(options: WorkerOptions) {
  const { query, withWorkspaceTx: tx, env, log = console.log } = options;
  const minutes = Number(env.MOMENTS_INTERVAL_MINUTES ?? 15);
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440) throw Error('MOMENTS_INTERVAL_MINUTES 须为 1 到 1440');
  let active = true;
  let running = false;
  let waiting = false;
  async function tick() {
    if (!active || running) return;
    running = true;
    try {
      const { rows: [schema] } = await query(
        `SELECT to_regclass('cl_moments') IS NOT NULL AND to_regclass('cl_moment_art') IS NOT NULL AS ready`,
      );
      if (!schema?.ready) {
        if (!waiting) log('[source-moments] 等待时刻表就绪');
        waiting = true;
        return;
      }
      waiting = false;
      const { rows } = await query('SELECT id::text FROM workspaces ORDER BY id');
      for (const { id } of rows) {
        if (!active) break;
        try {
          const selected = await runMomentBatch(tx, id);
          if (selected) log('[source-moments] 本轮选出 ' + selected + ' 张小笺');
          // Order and artwork are independent of the private text, including its classification.
          const hasCards = await tx(id, async db => (await db.query(
            'SELECT 1 FROM cl_moments WHERE workspace_id=$1 AND kind IS NOT NULL LIMIT 1', [id],
          )).rows.length > 0);
          if (!hasCards) continue;
          for (const kind of momentKinds) {
            if (!active) break;
            try {
              const state = await generateMomentArt(tx, id, kind, env);
              if (state === 'disabled') {
                log('[source-moments] 缺少有效画意确认或 Bella 凭据，本轮只做文字小笺');
                break;
              }
              if (state === 'blocked' || state === 'ready') log('[source-moments] ' + kind + ' ' + state);
            } catch {
              log('[source-moments] ' + kind + ' 配图失败，已保留文字和重试记录');
            }
          }
        } catch {
          log('[source-moments] 单个工作区处理失败，下轮重试');
        }
      }
    } catch {
      log('[source-moments] 无法读取调度状态，下轮重试');
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => void tick(), minutes * 60_000);
  timer.unref();
  void tick();
  return {
    stop() { active = false; clearInterval(timer); },
    runNow: tick,
  };
}

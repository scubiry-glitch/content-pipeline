import { buildLabel, runtimeCommit } from './workerVersion.js';
import { writingPanel } from './writingRoute.js';
import { workerMetrics } from './workerMetrics.js';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  KNOWN_WORKERS, isWorkerEligibleForTask,
  beijing,
  choose,
  fallbackOrder,
  isRetryableError,
  laptop,
  localMac,
  markWorkerCooldown,
  meetingTarget,
  pruneFailedWorkers,
  retryBackoffMs,
  type DispatchTask,
  type Feature,
  type Worker,
} from './dispatchPolicy.js';

export {
  beijing,
  choose,
  fallbackOrder,
  isRetryableError,
  laptop,
  localMac,
  meetingTarget,
  type DispatchTask,
  type Feature,
  type Worker,
};

type Task = DispatchTask;
type Db = { query(sql: string, args?: any[]): Promise<{ rows: any[] }> };
type Tx = <T>(workspace: string, run: (db: Db) => Promise<T>) => Promise<T>;
type Slots = {
  stats(): { running: number; pending: number; concurrency: number };
  reserveBackground(): null | (() => void);
};

export async function requestReview(db: Db, ws: string) {
  const { rows } = await db.query("SELECT to_regclass('dispatch_tasks') IS NOT NULL AS ready");
  if (!rows[0]?.ready) return false;
  await db.query(
    `INSERT INTO dispatch_tasks(workspace_id,task,requested) VALUES($1,'review',clock_timestamp())
 ON CONFLICT(workspace_id,task) DO UPDATE SET
  requested=clock_timestamp(),
  attempts=0,
  next_retry_at=NULL,
  failed_workers='{}'::jsonb
 WHERE dispatch_tasks.workspace_id=$1`,
    [ws],
  );
  return true;
}

export function createDispatch(opts: {
  worker: string;
  machine?: string;
  build?: string;
  peerCommit?: () => string;
  online?: () => boolean;
  query: Db['query'];
  tx: Tx;
  slots?: Slots;
  features: Feature[];
  onReview?: (ws: string) => Promise<void>;
  log?: (message: string) => void;
}) {
  const { worker, tx, slots } = opts;
  if (!(KNOWN_WORKERS as readonly string[]).includes(worker)) throw Error('未知执行节点');
  const instance = randomUUID();
  const machine = opts.machine || hostname();
  const hostBuild = opts.build || runtimeCommit();
  const build = () => buildLabel(hostBuild, opts.peerCommit);
  const features = new Set<Feature>(opts.features.filter(f=>isWorkerEligibleForTask(worker,f)));
  const active = new Set<string>();
  const claiming = new Set<string>();
  let pending: Promise<void> | undefined;
  let registering: Promise<boolean> | undefined;
  let delay = 0;
  let retryAt = 0;
  let closed = false;
  const warn = () => (opts.log ?? console.warn)('[dispatch] 调度状态不可用，等待下一轮');

  const accepting = () => !closed && opts.online?.() !== false && Date.now() >= retryAt;
  function registrationFailed() {
    if (Date.now() < retryAt) return;
    delay = Math.min(120_000, delay * 2 || 30_000);
    retryAt = Date.now() + delay;
    warn();
  }

  async function available() {
    if (!accepting()) return false;
    const { rows } = await opts.query(
      "SELECT to_regclass('dispatch_workers') IS NOT NULL AND to_regclass('dispatch_tasks') IS NOT NULL AS ready",
    );
    return !!rows[0]?.ready;
  }

  async function beat(ws: string) {
    const stats = slots?.stats() ?? { concurrency: 1, running: active.size, pending: 0 };
    const free = Math.max(0, stats.concurrency - stats.running - stats.pending);
    return tx(ws, async (db) => {
      if (!accepting()) return false;
      const { rows } = await db.query(
        `INSERT INTO dispatch_workers AS w(workspace_id,worker,instance,features,capacity,free,heartbeat,machine,build)
     VALUES($1,$2,$3,$4,$5,$6,now(),$7,$8) ON CONFLICT(workspace_id,worker) DO UPDATE SET
      instance=excluded.instance,machine=excluded.machine,build=excluded.build,features=excluded.features,capacity=excluded.capacity,free=excluded.free,heartbeat=now()
     WHERE w.workspace_id=$1 AND (w.instance=$3 OR w.heartbeat<now()-interval '90 seconds') RETURNING worker`,
        [ws, worker, instance, [...features], stats.concurrency, free, machine, build()],
      );
      return !!rows.length;
    });
  }

  // 批量注册与按需注册共用单一通道。长任务本身不占用该通道。
  async function register(ws: string) {
    while (pending || registering) await (pending ?? registering);
    if (!accepting()) return false;
    registering = beat(ws).finally(() => { registering = undefined; });
    return registering;
  }

  async function renewLeases() {
    const leases = new Map<string, string[]>();
    for (const key of active) {
      const [ws, task] = key.split('/');
      const tasks = leases.get(ws) ?? [];
      tasks.push(task);
      leases.set(ws, tasks);
    }
    for (const [ws, tasks] of leases) {
      if (closed) return;
      await tx(ws, (db) => db.query(
        `UPDATE dispatch_tasks SET expires=now()+interval '120 seconds'
         WHERE workspace_id=$1 AND owner=$2 AND expires>now() AND task=ANY($3::text[])`,
        [ws, instance, tasks],
      ));
    }
  }

  async function finalizeTask(ws: string, task: Task, ran: boolean, ok: boolean, jobError: string | null) {
    await tx(ws, async (db) => {
      if (!ran) {
        await db.query(
          `UPDATE dispatch_tasks SET owner=NULL,expires=NULL,outcome='deferred'
     WHERE workspace_id=$1 AND task=$2 AND owner=$3`,
          [ws, task, instance],
        );
        return;
      }
      if (ok) {
        await db.query(
          `UPDATE dispatch_tasks SET owner=NULL,expires=NULL,outcome='ok',completed=started,
      attempts=0,next_retry_at=NULL,last_error=NULL,failed_workers='{}'::jsonb
     WHERE workspace_id=$1 AND task=$2 AND owner=$3`,
          [ws, task, instance],
        );
        return;
      }
      const rowRes = await db.query(
        `SELECT attempts,max_attempts,failed_workers FROM dispatch_tasks WHERE workspace_id=$1 AND task=$2`,
        [ws, task],
      );
      const cur = (rowRes.rows[0] ?? {}) as { attempts?: number; max_attempts?: number; failed_workers?: unknown };
      const nextAttempts = Number(cur.attempts ?? 0) + 1;
      const maxAttempts = Number(cur.max_attempts ?? 3);
      const updatedFailed = markWorkerCooldown(cur.failed_workers, worker, nextAttempts);
      const liveRes = await db.query(
        `SELECT worker,features,free FROM dispatch_workers
     WHERE workspace_id=$1 AND NOT paused AND heartbeat>now()-interval '90 seconds'`,
        [ws],
      );
      const hasFallback = choose(task, liveRes.rows, { failedWorkers: updatedFailed }) !== null;
      const shouldRetry = isRetryableError(jobError) && nextAttempts < maxAttempts;
      const outcome = shouldRetry ? 'retry' : 'failed';
      const delayMs = shouldRetry ? retryBackoffMs(nextAttempts, hasFallback) : 15 * 60_000;
      await db.query(
        `UPDATE dispatch_tasks SET owner=NULL,expires=NULL,outcome=$4,
      attempts=$5,failed_workers=$6::jsonb,last_error=$7,
      next_retry_at=now()+($8::int * interval '1 millisecond')
     WHERE workspace_id=$1 AND task=$2 AND owner=$3`,
        [
          ws,
          task,
          instance,
          outcome,
          nextAttempts,
          JSON.stringify(updatedFailed),
          (jobError ?? 'task failed').slice(0, 500),
          delayMs,
        ],
      );
    });
  }

  async function claim(ws: string, task: Task) {
    return tx(ws, async (db) => {
      if (!accepting()) return false;
      const existingRes = await db.query(
        `SELECT next_retry_at,requested,started,failed_workers
     FROM dispatch_tasks WHERE workspace_id=$1 AND task=$2`,
        [ws, task],
      );
      const existing = existingRes.rows[0] as
        | { next_retry_at?: string | Date | null; requested?: string | Date | null; started?: string | Date | null; failed_workers?: unknown }
        | undefined;
      const superseded =
        existing?.requested != null &&
        (existing.started == null || new Date(existing.requested).getTime() > new Date(existing.started).getTime());
      if (existing?.next_retry_at && !superseded && new Date(existing.next_retry_at).getTime() > Date.now()) {
        return false;
      }
      const failedWorkers = pruneFailedWorkers(existing?.failed_workers);
      const { rows } = await db.query(
        `SELECT worker,features,free FROM dispatch_workers
    WHERE workspace_id=$1 AND NOT paused AND heartbeat>now()-interval '90 seconds'`,
        [ws],
      );
      if (choose(task, rows, { failedWorkers }) !== worker) return false;
      if (task === 'review') {
        const request = await db.query(
          `SELECT 1 FROM dispatch_tasks WHERE workspace_id=$1 AND task='review'
     AND requested IS NOT NULL AND (completed IS NULL OR requested>completed)`,
          [ws],
        );
        if (!request.rows.length) return false;
      }
      if (!accepting()) return false;
      const r = await db.query(
        `INSERT INTO dispatch_tasks AS t(workspace_id,task,owner,worker,expires,started,outcome,failed_workers)
    VALUES($1,$2,$3,$4,now()+interval '120 seconds',clock_timestamp(),'running',$5::jsonb)
    ON CONFLICT(workspace_id,task) DO UPDATE SET
     owner=$3,worker=$4,expires=excluded.expires,started=clock_timestamp(),outcome='running',failed_workers=$5::jsonb
    WHERE t.workspace_id=$1 AND (t.owner IS NULL OR t.expires<=now())
    AND (t.next_retry_at IS NULL OR t.next_retry_at<=now() OR (t.requested IS NOT NULL AND (t.started IS NULL OR t.requested>t.started)))
    AND ($2<>'review' OR t.completed IS NULL OR t.requested>t.completed) RETURNING task`,
        [ws, task, instance, worker, JSON.stringify(failedWorkers)],
      );
      return !!r.rows.length;
    });
  }

  async function run(ws: string, task: Task, job: () => Promise<void>) {
    const key = ws + '/' + task;
    if (!accepting() || active.has(key) || claiming.has(key) || !features.has(task)) return false;
    claiming.add(key);
    try {
      if (!(await register(ws)) || !accepting() || !(await claim(ws, task))) return false;
    } catch (error) {
      registrationFailed();
      throw error;
    } finally {
      claiming.delete(key);
    }
    let ran = false;
    let ok = false;
    let jobError: string | null = null;
    const release = slots ? slots.reserveBackground() : active.size ? null : () => {};
    try {
      if (!release || !accepting()) return false;
      active.add(key);
      ran = true;
      await job();
      ok = true;
      return true;
    } catch (err) {
      jobError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      active.delete(key);
      release?.();
      await finalizeTask(ws, task, ran, ok, jobError);
    }
  }

  let review: Promise<void> | undefined;
  async function pulse() {
    if (closed) return;
    // 先续租已接下的任务。远端离线或注册退避时，不能刷新节点心跳或领取新任务。
    if (active.size) await renewLeases();
    if (registering) await registering;
    if (!(await available()) || !accepting()) return;
    const { rows } = await opts.query('SELECT id::text FROM workspaces ORDER BY id');
    if (!accepting()) return;
    const ids = rows.map((r) => r.id);
    const stats = slots?.stats() ?? { concurrency: 1, running: active.size, pending: 0 };
    const free = Math.max(0, stats.concurrency - stats.running - stats.pending);
    const refreshed = await opts.query(
      `UPDATE dispatch_workers SET instance=$3,heartbeat=now(),capacity=$4,free=$5,features=$6,machine=$7,build=$8
    WHERE workspace_id=ANY($1::uuid[]) AND worker=$2 AND (instance=$3 OR heartbeat<now()-interval '90 seconds') RETURNING workspace_id`,
      [ids, worker, instance, stats.concurrency, free, [...features], machine, build()],
    );
    const seen = new Set(refreshed.rows.map((r) => r.workspace_id));
    for (const id of ids) {
      if (!accepting()) return;
      if (!seen.has(id)) await beat(id);
    }
    if (!accepting()) return;
    delay = retryAt = 0;
    if (!review && opts.onReview) {
      review = (async () => {
        // Skip idle workspaces on the shared pool. Under RLS use the scoped transaction fallback.
        const pendingReviews = await opts.query(
          `SELECT workspace_id::text AS id FROM dispatch_tasks WHERE workspace_id=ANY($1::uuid[])
           AND task='review' AND requested IS NOT NULL AND (completed IS NULL OR requested>completed)
           UNION ALL SELECT NULL WHERE row_security_active('dispatch_tasks')`, [ids]);
        const targets = pendingReviews.rows.some(row => !row.id) ? rows : pendingReviews.rows;
        for (const { id } of targets) {
          if (!accepting()) return;
          try {
            await run(id, 'review', () => opts.onReview!(id));
          } catch {
            warn();
          }
        }
      })().catch(warn).finally(() => {
        review = undefined;
      });
    }
  }

  const tick = () =>
    (pending ??= pulse()
      .catch(registrationFailed)
      .finally(() => {
        pending = undefined;
      }));
  const timer = setInterval(() => void tick(), 30000);
  timer.unref();
  void tick();
  return {
    instance,
    run,
    available,
    enable: (f: Feature) => { if(isWorkerEligibleForTask(worker,f)) features.add(f); },
    tick,
    async stop() {
      closed = true;
      clearInterval(timer);
      await pending;
      await registering?.catch(() => {});
      await review;
    },
  };
}
export type Dispatch = ReturnType<typeof createDispatch>;

export async function dispatchStatus(db: Db, ws: string, admin = false) {
  const { rows } = await db.query("SELECT to_regclass('dispatch_workers') IS NOT NULL AS ready");
  if (!rows[0]?.ready) return { ready: false };
  const workers = await db.query(
    `SELECT worker,${admin ? "instance,machine,build," : ""}paused,features,capacity,heartbeat,heartbeat>now()-interval '90 seconds' AS online,
 CASE WHEN heartbeat>now()-interval '90 seconds' THEN free ELSE 0 END AS free
 FROM dispatch_workers WHERE workspace_id=$1 ORDER BY worker`,
    [ws],
  );
  const tasks = await db.query(
    `SELECT task,worker,requested,started,completed,outcome,attempts,max_attempts,next_retry_at,last_error,failed_workers,expires>now() AS leased
 FROM dispatch_tasks WHERE workspace_id=$1 ORDER BY task`,
    [ws],
  );
  const queue = await db.query(
    `SELECT count(*)::int AS pending FROM dispatch_enrichment WHERE workspace_id=$1 AND completed IS NULL`,
    [ws],
  );
  const live=workers.rows.filter(w=>w.online && !w.paused);
  const writing=live.some(w=>w.features.includes('writing')) ? null
    : await writingPanel(ws,live,undefined,tasks.rows.find(t=>t.task==='writing'));
  return { ready: true, workers: workers.rows, tasks: tasks.rows, enrichment: queue.rows[0], writing };
}

export async function workerPanel(db: Db, ws: string, change?: {worker:string; instance:string; paused:boolean}) {
  if (change) {
    const changed = await db.query(
      `UPDATE dispatch_workers SET paused=$4 WHERE workspace_id=$1 AND worker=$2 AND instance=$3
       AND build IS NOT NULL RETURNING worker`,[ws,change.worker,change.instance,change.paused]);
    if (!changed.rows.length) return null;
  }
  const status = await dispatchStatus(db,ws,true);
  const runs = await db.query(
    `SELECT module,coalesce(target_worker,'auto') AS worker,state,count(*)::int AS total
     FROM mn_runs WHERE workspace_id=$1 AND state IN ('running','queued') GROUP BY 1,2,3`,[ws]);
  const mail = await db.query(
    `SELECT count(*)::int AS leased, count(*) FILTER (WHERE writing_due_at<=now())::int AS due
     FROM cl_moments WHERE workspace_id=$1 AND writing_state='leased'`,[ws]);
  const nodes = status.workers ?? [];
  const merged = nodes.some(w=>w.worker===beijing && w.features.includes('meeting'));
  const workers = nodes.filter(w=>!merged || w.worker!=='cloud-worker-14' || w.online);
  const metrics = await workerMetrics(db,ws);
  return {workers, metrics, tasks:(status.tasks??[]).map(({task,worker,outcome,leased,attempts}) =>
    ({task,worker,outcome,leased,attempts})), runs:runs.rows, mailbox:mail.rows[0],writing:status.writing};
}

import { randomUUID } from 'node:crypto';

export const laptop = 'laptop-worker';
export const beijing = 'volcano-beijing';
type Feature = 'meeting' | 'review' | 'enrich' | 'excerpt' | 'document' | 'writing' | 'art';
type Task = Exclude<Feature, 'meeting'>;
export type Worker = { worker: string; free: number; features: Feature[] };
type Db = { query(sql: string, args?: any[]): Promise<{ rows: any[] }> };
type Tx = <T>(workspace: string, run: (db: Db) => Promise<T>) => Promise<T>;
type Slots = {
  stats(): { running: number; pending: number; concurrency: number };
  reserveBackground(): null | (() => void);
};
export function choose(task: Feature, live: Worker[]) {
  const order = ['meeting', 'review', 'excerpt'].includes(task) ? [laptop] : [beijing, laptop];
  return order.find((id) => live.some((w) => w.worker === id && w.free > 0 && w.features.includes(task))) ?? null;
}

export function meetingTarget(hint: string | null | undefined) {
  if (hint?.trim() && ![laptop, 'local-mac'].includes(hint.trim())) throw Error('该节点不能领取会议任务');
  return hint?.trim() || laptop;
}

export async function requestReview(db: Db, ws: string) {
  const { rows } = await db.query("SELECT to_regclass('dispatch_tasks') IS NOT NULL AS ready");
  if (!rows[0]?.ready) return false;
  await db.query(
    `INSERT INTO dispatch_tasks(workspace_id,task,requested) VALUES($1,'review',now())
 ON CONFLICT(workspace_id,task) DO UPDATE SET requested=now() WHERE dispatch_tasks.workspace_id=$1`,
    [ws],
  );
  return true;
}

export function createDispatch(opts: {
  worker: string;
  query: Db['query'];
  tx: Tx;
  slots?: Slots;
  features: Feature[];
  onReview?: (ws: string) => Promise<void>;
  log?: (message: string) => void;
}) {
  const { worker, tx, slots } = opts;
  if (worker !== laptop && worker !== beijing) throw Error('未知执行节点');
  const instance = randomUUID(),
    features = new Set(opts.features);
  const active = new Set<string>();
  let closed = false;
  const warn = () => (opts.log ?? console.warn)('[dispatch] 调度状态不可用，等待下一轮');
  async function available() {
    const { rows } = await opts.query(
      "SELECT to_regclass('dispatch_workers') IS NOT NULL AND to_regclass('dispatch_tasks') IS NOT NULL AS ready",
    );
    return !!rows[0]?.ready;
  }
  async function beat(ws: string) {
    const stats = slots?.stats() ?? { concurrency: 1, running: active.size, pending: 0 };
    const free = Math.max(0, stats.concurrency - stats.running - stats.pending);
    return tx(ws, async (db) => {
      const { rows } = await db.query(
        `INSERT INTO dispatch_workers AS w(workspace_id,worker,instance,features,capacity,free,heartbeat)
     VALUES($1,$2,$3,$4,$5,$6,now()) ON CONFLICT(workspace_id,worker) DO UPDATE SET
      instance=excluded.instance,features=excluded.features,capacity=excluded.capacity,free=excluded.free,heartbeat=now()
     WHERE w.workspace_id=$1 AND (w.instance=$3 OR w.heartbeat<now()-interval '90 seconds') RETURNING worker`,
        [ws, worker, instance, [...features], stats.concurrency, free],
      );
      if (rows.length && active.size)
        await db.query(
          `UPDATE dispatch_tasks SET expires=now()+interval '120 seconds'
     WHERE workspace_id=$1 AND owner=$2 AND expires>now()`,
          [ws, instance],
        );
      return !!rows.length;
    });
  }
  async function run(ws: string, task: Task, job: () => Promise<void>) {
    const key = ws + '/' + task;
    if (closed || active.has(key) || !features.has(task) || !(await beat(ws))) return false;
    const claimed = await tx(ws, async (db) => {
      const { rows } = await db.query(
        `SELECT worker,features,free FROM dispatch_workers
    WHERE workspace_id=$1 AND heartbeat>now()-interval '90 seconds'`,
        [ws],
      );
      if (choose(task, rows) !== worker) return false;
      if (task === 'review') {
        const request = await db.query(
          `SELECT 1 FROM dispatch_tasks WHERE workspace_id=$1 AND task='review'
     AND requested IS NOT NULL AND (completed IS NULL OR requested>completed)`,
          [ws],
        );
        if (!request.rows.length) return false;
      }
      const r = await db.query(
        `INSERT INTO dispatch_tasks AS t(workspace_id,task,owner,worker,expires,started,outcome)
    VALUES($1,$2,$3,$4,now()+interval '120 seconds',now(),'running')
    ON CONFLICT(workspace_id,task) DO UPDATE SET owner=$3,worker=$4,expires=excluded.expires,started=now(),outcome='running'
    WHERE t.workspace_id=$1 AND (t.owner IS NULL OR t.expires<=now())
    AND ($2<>'review' OR t.completed IS NULL OR t.requested>t.completed) RETURNING task`,
        [ws, task, instance, worker],
      );
      return !!r.rows.length;
    });
    if (!claimed) return false;
    let outcome = 'deferred';
    const release = slots ? slots.reserveBackground() : active.size ? null : () => {};
    try {
      if (!release || closed) return false;
      active.add(key);
      outcome = 'failed';
      await job();
      outcome = 'ok';
      return true;
    } finally {
      active.delete(key);
      release?.();
      await tx(ws, (db) =>
        db.query(
          `UPDATE dispatch_tasks SET owner=NULL,expires=NULL,outcome=$4,
    completed=CASE WHEN $4='ok' THEN started ELSE completed END
    WHERE workspace_id=$1 AND task=$2 AND owner=$3`,
          [ws, task, instance, outcome],
        ),
      );
    }
  }
  let pending: Promise<void> | undefined;
  let review: Promise<void> | undefined;
  async function pulse() {
    if (closed || !(await available())) return;
    const { rows } = await opts.query('SELECT id::text FROM workspaces ORDER BY id');
    // Refresh this process's rows in one round trip. Under strict RLS, invisible rows
    // are registered and renewed using the per-workspace transaction below.
    const ids = rows.map((r) => r.id);
    const stats = slots?.stats() ?? { concurrency: 1, running: active.size, pending: 0 };
    const free = Math.max(0, stats.concurrency - stats.running - stats.pending);
    const refreshed = await opts.query(
      `UPDATE dispatch_workers SET instance=$3,heartbeat=now(),capacity=$4,free=$5,features=$6
    WHERE workspace_id=ANY($1::uuid[]) AND worker=$2 AND (instance=$3 OR heartbeat<now()-interval '90 seconds') RETURNING workspace_id`,
      [ids, worker, instance, stats.concurrency, free, [...features]],
    );
    const seen = new Set(refreshed.rows.map((r) => r.workspace_id));
    const renewing = new Set([...active].map((key) => key.split('/')[0]));
    for (const id of ids.sort((a, b) => Number(renewing.has(b)) - Number(renewing.has(a)))) {
      if (closed) return;
      if (seen.has(id) && !renewing.has(id)) continue;
      try {
        await beat(id);
      } catch {
        warn();
      }
    }
    if (!review && opts.onReview) {
      review = (async () => {
        for (const { id } of rows) {
          if (closed) return;
          try {
            await run(id, 'review', () => opts.onReview!(id));
          } catch {
            warn();
          }
        }
      })().finally(() => {
        review = undefined;
      });
    }
  }
  const tick = () =>
    (pending ??= pulse()
      .catch(warn)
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
    enable: (f: Feature) => features.add(f),
    tick,
    async stop() {
      closed = true;
      clearInterval(timer);
      await pending;
      await review;
    },
  };
}
export type Dispatch = ReturnType<typeof createDispatch>;

export async function dispatchStatus(db: Db, ws: string) {
  const { rows } = await db.query("SELECT to_regclass('dispatch_workers') IS NOT NULL AS ready");
  if (!rows[0]?.ready) return { ready: false };
  const workers = await db.query(
    `SELECT worker,features,capacity,heartbeat,heartbeat>now()-interval '90 seconds' AS online,
 CASE WHEN heartbeat>now()-interval '90 seconds' THEN free ELSE 0 END AS free
 FROM dispatch_workers WHERE workspace_id=$1 ORDER BY worker`,
    [ws],
  );
  const tasks = await db.query(
    `SELECT task,worker,requested,started,completed,outcome,expires>now() AS leased
 FROM dispatch_tasks WHERE workspace_id=$1 ORDER BY task`,
    [ws],
  );
  const queue = await db.query(
    `SELECT count(*)::int AS pending FROM dispatch_enrichment WHERE workspace_id=$1 AND completed IS NULL`,
    [ws],
  );
  return { ready: true, workers: workers.rows, tasks: tasks.rows, enrichment: queue.rows[0] };
}

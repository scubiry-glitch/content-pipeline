import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { registerAccountSlots, withBellaModelSlot, withMeetingWorkspace } from '../../../src/kernel/operations/accountSlots.js';
import { accountDigest, sealBella } from '../../../src/kernel/operations/bellaVault.js';
import { beijing, laptop, localMac } from '../../../src/kernel/operations/dispatchPolicy.js';
import { RunEngine } from '../../../src/modules/meeting-notes/runs/runEngine.js';
import { RunQueue } from '../../../src/modules/meeting-notes/runs/runQueue.js';
import { persistAnalysisToAsset } from '../../../src/modules/meeting-notes/runs/composeAnalysis.js';
import type { DatabaseAdapter } from '../../../src/modules/meeting-notes/types.js';

import * as routing from '../../../src/modules/run-routing/index.js';
import * as stagedRunner from '../../../src/modules/meeting-notes/runs/staged/stagedRunner.js';

// 同进程模拟节点身份，隔离 wiki、外部服务和 staged 分析。领取、槽位、写回及终态都走真实代码。
const worker = new AsyncLocalStorage<string>();
const staged = vi.spyOn(stagedRunner, 'runStagedMode');
vi.spyOn(routing, 'getWorkerId').mockImplementation(() => worker.getStore()!);
vi.spyOn(routing, 'workerAcceptsModule').mockReturnValue(true);
vi.mock('../../../src/lib/wikiRoot.js', () => ({ resolveWorkspaceSlug: () => 'test', resolveWikiRoot: () => null }));
vi.mock('../../../src/modules/meeting-notes/adapters/pipeline.js', () => ({ llmUsageStorage: new AsyncLocalStorage() }));

if (!process.env.TEST_DATABASE_URL?.trim()) throw new Error('需要隔离的 TEST_DATABASE_URL');
const schema = 'claim_' + randomUUID().replaceAll('-', '');
const ws = randomUUID();
const config = { connectionString: process.env.TEST_DATABASE_URL, options: '-c search_path=' + schema, application_name: schema };
const db = new Pool({ ...config, max: 16 });
const peer = new Pool(config);
const vault = { master: randomBytes(32), baseUrl: 'http://127.0.0.1' };
const accounts = ['one', 'two', 'three'].map(name => ({ name, uuid: randomUUID(), key: 'ak-' + randomUUID() }));
afterAll(async () => {
  vi.restoreAllMocks();
  await Promise.all([db.end(), peer.end()]);
});

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

const instances = new Map([localMac, laptop, beijing].map(node => [node, randomUUID()]));
beforeAll(async () => {
  // 并发会话需要已提交的表，使用一次性测试库中的独立 schema。
  await db.query(`CREATE SCHEMA ${schema};
    CREATE TABLE workspaces(id uuid PRIMARY KEY, slug text);
    CREATE TABLE mn_runs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
      module text DEFAULT 'mn', scope_kind text, scope_id uuid, axis text, sub_dims text[], preset text,
      strategy_spec text, state text, triggered_by text, parent_run_id uuid, metadata jsonb,
      stage text, depends_on uuid[], trigger_meeting_id uuid, target_worker text, preferred_worker text,
      failed_workers jsonb, next_retry_at timestamptz, worker_id text, started_at timestamptz, finished_at timestamptz,
      last_heartbeat_at timestamptz, progress_pct int, cost_ms int, cost_tokens int,
      created_at timestamptz DEFAULT now() - interval '2 minutes');
    CREATE TABLE assets(id uuid PRIMARY KEY, workspace_id uuid NOT NULL, content text, metadata jsonb DEFAULT '{}', writes int DEFAULT 0);
    CREATE TABLE mn_meeting_participants(id uuid, workspace_id uuid NOT NULL, meeting_id uuid, status text,
      confirmed_person_id uuid, raw_label text, role text);
    CREATE FUNCTION count_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW.writes := OLD.writes + 1; RETURN NEW; END $$;
    CREATE TRIGGER count_analysis BEFORE UPDATE OF metadata ON assets FOR EACH ROW EXECUTE FUNCTION count_write();`);
  for (const file of [
    'src/modules/content-library/migrations/039-dispatch.sql',
    'src/modules/content-library/migrations/045-worker-redundancy.sql',
    'src/db/migrations/057-bella-accounts.sql',
  ]) {
    const sql = readFileSync(file, 'utf8');
    await db.query(sql);
    await db.query(sql);
  }
  await db.query('INSERT INTO workspaces VALUES ($1, $2)', [ws, 'test']);
  for (const [node, instance] of instances) {
    await db.query(`INSERT INTO dispatch_workers(workspace_id, worker, instance, features, capacity, free, heartbeat)
      VALUES ($1, $2, $3, '{meeting}', 5, 5, now())`, [ws, node, instance]);
  }
  for (const a of accounts) {
    await db.query('INSERT INTO kernel_bella_accounts(workspace_id, account_id, sealed, enabled) VALUES ($1,$2,$3,true)',
      [ws, accountDigest(a.uuid), sealBella(vault.master, ws, a)]);
  }
  registerAccountSlots(db, 'bella', 2, vault);
});

async function locks() {
  const result = await db.query(`SELECT count(*)::int AS n FROM pg_locks JOIN pg_stat_activity USING(pid)
    WHERE locktype='advisory' AND granted AND application_name=$1`, [schema]);
  return result.rows[0].n;
}

async function writeAnalysis(database: DatabaseAdapter, runId: string, meetingId: string) {
  const result = await persistAnalysisToAsset(database, meetingId, {
    summary: { decision: '合成会议', actionItems: [], risks: [] },
    tension: [], newCognition: [], focusMap: [], consensus: [], crossView: [],
    _generated: { by: 'staged', runId, at: new Date().toISOString(), phase: 1 },
  });
  expect(result).toBe('written');
  // RunEngine 只等待 staged 完成，不读取模型的中间产物。
  return {} as stagedRunner.StagedRunResult;
}

// 跳过构造器的周期清扫与孤儿进程回收，让测试控制每一轮领取时机。
function engine(node: string, concurrency = 5) {
  const queue = new RunQueue<Parameters<RunEngine['execute']>[0]>(concurrency);
  const runner: RunEngine = Object.assign(Object.create(RunEngine.prototype), {
    queue, workerId: node, dispatchInstance: instances.get(node), executorDisabled: true,
    deps: { db, eventBus: { publish: vi.fn() }, expertApplication: { resolveForMeetingKind: () => null } },
  });
  return {
    runner, queue,
    recover: () => worker.run(node, async () => (await runner.recoverQueuedRuns()).recovered),
    start: () => queue.start(item => worker.run(node, () => runner['execute'](item.payload))),
  };
}

async function idle(workers: ReturnType<typeof engine>[]) {
  await vi.waitFor(() => {
    for (const { queue } of workers) expect(queue.stats().running).toBe(0);
  }, { timeout: 4000 });
}

async function enqueue(workerHint?: string) {
  const id = randomUUID();
  await db.query('INSERT INTO assets(id, workspace_id, content) VALUES ($1,$2,$3)', [id, ws, '合成会议 ' + id]);
  const result = await engine(localMac).runner.enqueue({
    workspaceId: ws, scope: { kind: 'meeting', id }, axis: 'all', triggeredBy: 'manual',
    mode: 'staged', workerHint, routeMode: workerHint ? 'locked' : 'auto',
  });
  expect(result.ok).toBe(true);
  return result.runId!;
}

async function checkResults(ids: string[], node: string) {
  const { rows } = await db.query(`SELECT r.id, r.state, r.worker_id, a.writes,
    a.metadata #>> '{analysis,_generated,runId}' AS producer
    FROM mn_runs r JOIN assets a ON a.id=r.scope_id AND a.workspace_id=r.workspace_id
    WHERE r.workspace_id=$1 AND r.id=ANY($2::uuid[]) ORDER BY r.id`, [ws, ids]);
  expect(rows).toEqual([...ids].sort().map(id => ({ id, state: 'succeeded', worker_id: node, writes: 1, producer: id })));
}

it('五篇同时领取，两份本机队列竞争每篇只写一次，不使用原账号', async () => {
  staged.mockClear();
  const gate = barrier();
  const slots: string[] = [];
  const jobs = await Promise.all(Array.from({ length: 5 }, () => enqueue()));
  const workers = [engine(localMac), engine(localMac), engine(laptop), engine(beijing)];
  staged.mockImplementation(async ({ db }, { runId, meetingId }) => {
    await withBellaModelSlot('bella', 'glm-5.3-flash', async credential => {
      slots.push(credential?.token ?? 'original');
      await gate.wait;
    }, () => false);
    return writeAnalysis(db, runId, meetingId);
  });
  try {
    const recovered = await Promise.all(workers.map(w => w.recover()));
    expect(recovered).toEqual([5, 5, 0, 0]);
    workers.forEach(w => w.start());
    await vi.waitFor(() => expect(slots).toHaveLength(5), { timeout: 4000 });
    expect(slots).not.toContain('original');
    expect(await locks()).toBe(5);
  } finally {
    gate.release();
    await idle(workers);
  }
  expect(staged).toHaveBeenCalledTimes(5);
  await checkResults(jobs, localMac);
  expect(await locks()).toBe(0);
});

it('按现网容量同时处理五篇，本机两席占满后笔记本领取余下三篇', async () => {
  const gate = barrier();
  const local = engine(localMac, 2);
  const backup = engine(laptop);
  const active = new Map<string, string>();
  const capacity = (limit: number, free: number) => db.query(
    'UPDATE dispatch_workers SET capacity=$3, free=$4, heartbeat=now() WHERE workspace_id=$1 AND worker=$2',
    [ws, localMac, limit, free],
  );
  staged.mockImplementation(async ({ db }, { runId, meetingId }) => {
    await withBellaModelSlot('bella', 'glm-5.3-flash', async () => {
      active.set(runId, worker.getStore()!);
      await gate.wait;
    }, () => false);
    return writeAnalysis(db, runId, meetingId);
  });
  const jobs = await Promise.all(Array.from({ length: 5 }, () => enqueue()));
  try {
    await capacity(2, 2);
    expect(await local.recover()).toBe(5);
    local.start();
    await vi.waitFor(() => expect(active.size).toBe(2), { timeout: 4000 });
    // 模拟下一次容量心跳，不改动任何任务的路由或归属。
    await capacity(2, 0);
    expect(await engine(beijing).recover()).toBe(0);
    expect(await backup.recover()).toBe(3);
    backup.start();
    await vi.waitFor(() => expect(active.size).toBe(5), { timeout: 4000 });
    expect([...active.values()].sort()).toEqual([localMac, localMac, laptop, laptop, laptop].sort());
    expect(await locks()).toBe(5);
  } finally {
    gate.release();
    await idle([local, backup]);
    await capacity(5, 5);
  }
  for (const node of [localMac, laptop]) await checkResults(jobs.filter(id => active.get(id) === node), node);
  expect(await locks()).toBe(0);
});

it('本机心跳失效由笔记本接管，只有北京在线时自动任务留队，显式指派可执行', async () => {
  staged.mockImplementation(({ db }, { runId, meetingId }) => writeAnalysis(db, runId, meetingId));
  const expire = (node: string) => db.query(`UPDATE dispatch_workers SET heartbeat=now()-interval '100 seconds'
    WHERE workspace_id=$1 AND worker=$2`, [ws, node]);
  const drain = async (expected: number[]) => {
    const workers = [engine(localMac), engine(laptop), engine(beijing)];
    expect(await Promise.all(workers.map(w => w.recover()))).toEqual(expected);
    workers.forEach(w => w.start());
    await idle(workers);
  };
  await expire(localMac);
  const backup = await enqueue();
  await drain([0, 1, 0]);
  await checkResults([backup], laptop);
  await expire(laptop);
  const pending = await enqueue();
  const assigned = await enqueue(beijing);
  await drain([0, 0, 1]);
  await checkResults([assigned], beijing);
  expect((await db.query('SELECT state FROM mn_runs WHERE id=$1 AND workspace_id=$2', [pending, ws])).rows[0].state).toBe('queued');
  await db.query('UPDATE dispatch_workers SET heartbeat=now() WHERE workspace_id=$1', [ws]);
  await drain([1, 0, 0]);
  await checkResults([pending], localMac);
});

it('三个池账号各两槽，原账号再接两次，另一连接池的第九次申请等待并复用已释放的槽', async () => {
  const gate = barrier();
  const tokens: string[] = [];
  const call = (callback: (token: string) => Promise<void>) => withMeetingWorkspace(ws, () =>
    withBellaModelSlot('bella', 'glm-5.3-flash', cred => callback(cred?.token ?? 'original'), () => false));
  const calls = Array.from({ length: 8 }, () => call(async token => { tokens.push(token); await gate.wait; }));
  let ninth: Promise<void> | undefined;
  try {
    await vi.waitFor(() => expect(tokens).toHaveLength(8), { timeout: 4000 });
    expect(tokens.sort()).toEqual([...accounts.map(a => a.uuid), 'original'].flatMap(id => [id, id]).sort());
    expect(await locks()).toBe(8);
    registerAccountSlots(peer, 'bella', 2, vault);
    // 首次申请用尽所有候选槽后应交还连接，等待重试期间不占连接。
    const released = vi.fn();
    peer.once('release', released);
    ninth = call(async token => { tokens.push(token); });
    await vi.waitFor(() => expect(released).toHaveBeenCalled(), { timeout: 4000 });
    expect(tokens).toHaveLength(8);
  } finally {
    gate.release();
    registerAccountSlots(db, 'bella', 2, vault);
    await Promise.all([...calls, ninth]);
  }
  expect(tokens).toHaveLength(9);
  await expect(call(async () => { throw Error('synthetic error'); })).rejects.toThrow('synthetic error');
  expect(await locks()).toBe(0);
});

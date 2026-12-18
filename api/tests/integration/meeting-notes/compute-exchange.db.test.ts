import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { registerAccountSlots } from '../../../src/kernel/operations/accountSlots.js';
import { accountDigest, sealBella } from '../../../src/kernel/operations/bellaVault.js';
import { beijing, laptop } from '../../../src/kernel/operations/dispatchPolicy.js';
import { withRunArchive } from '../../../src/lib/archiveBatch.js';
import { createPipelineDeps } from '../../../src/modules/meeting-notes/adapters/pipeline.js';
import { RunEngine } from '../../../src/modules/meeting-notes/runs/runEngine.js';
import { claimMnRun, prepareMnRunClaimWithFailover } from '../../../src/modules/meeting-notes/runs/workerFailover.js';
import { withMeetingSources, withStagedWorkspace } from '../../../src/modules/meeting-notes/runs/staged/meetingExchange.js';
import * as staged from '../../../src/modules/meeting-notes/runs/staged/stagedRunner.js';
import { registerMeetingExchange, runMeetingModel, type MeetingRequest } from '../../../src/providers/meetingExchange.js';
import { primary } from '../../../src/providers/meetingProtocol.js';

// 只替换机器身份、wiki、模型和传输。队列、条件领取、账号锁、外发审计和终态都经过实际 SQL。
vi.mock('../../../src/modules/run-routing/index.js', () => ({
  getWorkerId: () => process.env.WORKER_EXCHANGE_TARGET, workerAcceptsModule: () => true,
}));
vi.mock('../../../src/lib/wikiRoot.js', () => ({ resolveWorkspaceSlug: () => 'test', resolveWikiRoot: () => null }));

const connectionString = process.env.TEST_DATABASE_URL?.trim();
if (!connectionString) throw Error('需要隔离的 TEST_DATABASE_URL');
const schema = 'compute_exchange_' + randomUUID().replaceAll('-', '');
const db = new Pool({ connectionString, options: '-c search_path=' + schema, application_name: schema });
const vault = { master: randomBytes(32), baseUrl: 'http://127.0.0.1' };
const account = { name: 'synthetic', uuid: randomUUID(), key: 'ak-' + randomUUID() };
const receipt = { ok: true, modelUsage: { [primary]: {} }, content: 'synthetic reply', usage: {} };
const send = async ({ beforeSend }: MeetingRequest) => {
  await beforeSend?.();
  return receipt;
};
const request = vi.fn(send);
const publish = vi.fn(async (_event: string, _data: unknown) => {});
const analyze = () => runMeetingModel(primary, 'test system', 'synthetic transcript');
const runStage = vi.spyOn(staged, 'runStagedMode');
let unregister: () => void;
let ws: string;
let instance: string;

beforeAll(async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('unexpected network request'); }));
  for (const [key, value] of Object.entries({
    WORKER_ID: 'local-mac', WORKER_EXCHANGE_TARGET: beijing, MN_WORKER_ONLY: 'true', MN_API_ONLY: 'false',
    MEETING_EXCHANGE_APPROVED_BY: 'test-operator', MN_MODEL_ACCOUNT: 'bella', MN_STAGED_LLM: 'claude-cli',
    MN_STAGED_CLAUDE_MODEL: primary, ANTHROPIC_BASE_URL: 'https://bella-openapi.ke.com',
  })) vi.stubEnv(key, value);

  // 多连接必须能看到已提交的审计。一次性测试库内为本文件独立建 schema，不落到 public。
  await db.query(`CREATE SCHEMA ${schema};
    CREATE TABLE workspaces(id uuid PRIMARY KEY);
    CREATE TABLE assets(id varchar(50) PRIMARY KEY, workspace_id uuid NOT NULL, metadata jsonb DEFAULT '{}',
      is_hidden boolean, is_deleted boolean);
    CREATE TABLE mn_decisions();
    CREATE TABLE mn_commitments();
    CREATE TABLE mn_assumptions();
    CREATE TABLE mn_open_questions();
    CREATE TABLE mn_risks();
    CREATE TABLE mn_judgments();`);
  const runs = 'src/modules/meeting-notes/migrations/';
  for (const file of [
    runs + '006-runs-and-versions.sql', runs + '015-runs-heartbeat.sql', runs + '020-runs-module.sql',
    runs + '024-runs-dag.sql', runs + '025-run-routing.sql', runs + '056-runs-retry-fallback.sql',
    'src/modules/content-library/migrations/039-dispatch.sql',
    'src/modules/content-library/migrations/045-worker-redundancy.sql',
    'src/db/migrations/049-confidentiality-and-egress-audit.sql',
    'src/db/migrations/057-bella-accounts.sql',
  ]) {
    const sql = readFileSync(file, 'utf8');
    await db.query(sql);
    await db.query(sql);
  }
  await db.query('ALTER TABLE mn_runs ADD COLUMN workspace_id uuid NOT NULL REFERENCES workspaces(id)');
  registerAccountSlots(db, 'bella', 2, vault);
});

beforeEach(async () => {
  ws = randomUUID();
  instance = randomUUID();
  vi.stubEnv('WORKER_EXCHANGE_TARGET', beijing);
  unregister = registerMeetingExchange({ worker: beijing, request });
  request.mockReset().mockImplementation(send);
  publish.mockClear();
  runStage.mockReset().mockImplementation(async ({ llm }) => {
    await llm.completeWithSystem('test system', 'synthetic transcript', { provider: 'claude-cli' });
    return {} as staged.StagedRunResult;
  });
  await db.query('INSERT INTO workspaces VALUES ($1)', [ws]);
  await db.query(`INSERT INTO dispatch_workers(workspace_id,worker,instance,features,capacity,free,heartbeat)
    VALUES ($1,$2,$3,'{meeting}',3,3,now())`, [ws, beijing, instance]);
  await db.query('INSERT INTO kernel_bella_accounts(workspace_id,account_id,sealed,enabled) VALUES ($1,$2,$3,true)',
    [ws, accountDigest(account.uuid), sealBella(vault.master, ws, account)]);
});

afterEach(async () => {
  unregister?.();
  // 使前一例故意留队的任务不进入下一例的全局恢复扫描。
  await db.query("UPDATE mn_runs SET state='cancelled' WHERE workspace_id=$1 AND state='queued'", [ws]);
  await db.query("UPDATE dispatch_workers SET heartbeat=now()-interval '2 minutes' WHERE workspace_id=$1", [ws]);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await db.end();
});

async function seed(state = 'queued', routeMode = 'locked') {
  const runId = randomUUID(), meetingId = randomUUID();
  const workerId = state === 'running' ? 'test-owner' : null;
  await db.query('INSERT INTO assets(id, workspace_id) VALUES ($1,$2)', [meetingId, ws]);
  const metadata = routeMode === 'auto' ? { mode: 'staged', routeMode } : { mode: 'staged', workerHint: beijing, routeMode };
  await db.query(`INSERT INTO mn_runs(id,workspace_id,scope_kind,scope_id,axis,state,metadata,created_at,
    worker_id,target_worker,preferred_worker) VALUES ($1,$2,'meeting',$3,'all',$4,$5,now()-interval '2 minutes',$6,$7,$7)`,
    [runId, ws, meetingId, state, metadata, workerId, beijing]);
  return { runId, meetingId, workspaceId: ws, workerId: 'test-owner', instance, node: beijing };
}

function engine() {
  const runner = new RunEngine(createPipelineDeps({
    db,
    experts: { invoke: vi.fn() },
    expertApplication: { resolveForMeetingKind: () => null, shouldSkipExpertAnalysis: () => true },
    eventBus: { publish, subscribe: vi.fn(), unsubscribe: vi.fn() },
  }), vi.fn());
  runner.dispatchInstance = instance;
  return runner;
}

async function drain(runner: RunEngine) {
  await runner.recoverQueuedRuns();
  await vi.waitFor(() => expect(runner.dispatchSlots.stats()).toMatchObject({ running: 0, pending: 0 }), { timeout: 4000 });
}

async function row(runId: string) {
  return (await db.query('SELECT state,worker_id,retry_count FROM mn_runs WHERE workspace_id=$1 AND id=$2',
    [ws, runId])).rows[0];
}

async function audits() {
  return (await db.query('SELECT * FROM kernel_egress_audit WHERE workspace_id=$1', [ws])).rows;
}

// 模拟另一台机器通过独立会话申请同一账号的第一个槽。事务锁在这一条 SQL 后自动释放。
async function slotFree() {
  const lock = await db.query('SELECT pg_try_advisory_xact_lock(hashtext($1), 0) AS free',
    ['pipeline-model:bella:' + accountDigest(account.uuid)]);
  return lock.rows[0].free;
}

it('并发恢复只领取一次，发送时其他连接已能看到已提交的工作区审批，正文与凭据不入审计', async () => {
  const job = await seed();
  let atSend: unknown[] = [];
  let freeAtSend: boolean | undefined;
  request.mockImplementationOnce(async req => {
    atSend = await audits();
    freeAtSend = await slotFree();
    return send(req);
  });
  await Promise.all([drain(engine()), drain(engine())]);
  expect(await row(job.runId)).toMatchObject({ state: 'succeeded', retry_count: 0 });
  expect(freeAtSend).toBe(false);
  expect(await slotFree()).toBe(true);
  expect(publish.mock.calls.map(([name]) => name)).toEqual(['mn.run.started', 'mn.run.completed']);
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0][0]).toMatchObject({
    workspaceId: ws, runId: job.runId, worker: beijing,
    payload: { model: primary, account: { id: accountDigest(account.uuid) } },
  });
  expect(atSend).toEqual([expect.objectContaining({
    workspace_id: ws, item_ids: [job.meetingId], confirmed_by: 'test-operator', human_confirmed: true,
    payload_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
  })]);
  expect(await audits()).toEqual(atSend);
  for (const field of ['synthetic transcript', account.uuid, account.key]) expect(JSON.stringify(atSend)).not.toContain(field);
});

it('北京不领取自动路由、隐藏、已删除、归档、商密及跨工作区素材', async () => {
  const other = randomUUID();
  await db.query('INSERT INTO workspaces VALUES ($1)', [other]);
  const jobs = [await seed('queued', 'auto')];
  for (const [patch, ...args] of [
    ['is_hidden=true'], ['is_deleted=true'], [`metadata='{"archived":true}'`], ["confidentiality='secret'"],
    ['workspace_id=$3', other],
  ]) {
    const job = await seed();
    await db.query(`UPDATE assets SET ${patch} WHERE workspace_id=$1 AND id=$2`, [ws, job.meetingId, ...args]);
    jobs.push(job);
  }
  const runner = engine();
  expect(await runner.recoverQueuedRuns()).toEqual({ recovered: 0 });
  for (const job of jobs) expect(await row(job.runId)).toMatchObject({ state: 'queued', worker_id: null });
  expect(request).not.toHaveBeenCalled();
  expect(await audits()).toEqual([]);
});

it('即使其它工作区持有启用账号，本工作区最后一个账号停用后也不再领取', async () => {
  const job = await seed();
  const other = randomUUID();
  await db.query('INSERT INTO workspaces VALUES ($1)', [other]);
  await db.query('INSERT INTO kernel_bella_accounts(workspace_id,account_id,sealed,enabled) VALUES ($1,$2,$3,true)',
    [other, accountDigest(account.uuid), sealBella(vault.master, other, account)]);
  await db.query('UPDATE kernel_bella_accounts SET enabled=false WHERE workspace_id=$1', [ws]);
  expect(await engine().recoverQueuedRuns()).toEqual({ recovered: 0 });
  expect(await row(job.runId)).toMatchObject({ state: 'queued', worker_id: null });
  expect(request).not.toHaveBeenCalled();
});

function claim(runId: string, workerId: string) {
  return claimMnRun(db, {
    runId, workerId, node: beijing, dispatchInstance: instance, host: 'test-mini', pid: 11, failover: false,
  });
}

it('两个执行者竞争同一条任务，只有获胜者的标识被写入', async () => {
  const { runId } = await seed();
  const owners = [randomUUID(), randomUUID()];
  const results = await Promise.all(owners.map(owner => claim(runId, owner)));
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(await row(runId)).toMatchObject({ state: 'running', worker_id: owners[results.indexOf(true)] });
});

it.each(['pause', 'replace', 'stale', 'capability', 'hide'])('路由预检后配置改变，条件更新必须保留排队任务 (%s)', async change => {
  const job = await seed();
  const gate = await prepareMnRunClaimWithFailover(db, { runId: job.runId, node: beijing, dispatchInstance: instance });
  expect(gate.allowed).toBe(true);
  if (change === 'hide') await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1', [ws]);
  else await db.query(`UPDATE dispatch_workers SET paused=$3,instance=$4,
      heartbeat=now()-$5::int * interval '1 second',features=$6::text[]
    WHERE workspace_id=$1 AND worker=$2`, [ws, beijing, change === 'pause', change === 'replace' ? randomUUID() : instance,
    change === 'stale' ? 100 : 0, change === 'capability' ? ['art'] : ['meeting']]);
  expect(await claim(job.runId, randomUUID())).toBe(false);
  expect(await row(job.runId)).toMatchObject({ state: 'queued', worker_id: null });
  expect(await audits()).toEqual([]);
});

it.each(['workerId', 'instance', 'meetingId', 'workspaceId'])('实际审批拒绝错绑的 %s', async field => {
  const owner = await seed('running');
  await expect(withRunArchive({ runId: owner.runId }, () =>
    withStagedWorkspace({ ...owner, [field]: randomUUID() }, analyze))).rejects.toThrow(/denied/);
  expect(request).not.toHaveBeenCalled();
  expect(await audits()).toEqual([]);
});

it('北京只能使用被指派的单场素材，笔记本关联的每个来源也必须通过可见性检查', async () => {
  const owner = await seed('running');
  const source = randomUUID();
  await db.query('INSERT INTO assets(id, workspace_id) VALUES ($1,$2)', [source, ws]);
  const run = (node: string) => withRunArchive({ runId: owner.runId }, () =>
    withStagedWorkspace({ ...owner, node }, () => withMeetingSources([source], () =>
      withMeetingSources([owner.meetingId], analyze))));
  await expect(run(beijing)).rejects.toThrow(/denied/);
  expect(await audits()).toEqual([]);

  unregister();
  vi.stubEnv('WORKER_EXCHANGE_TARGET', laptop);
  unregister = registerMeetingExchange({ worker: laptop, request });
  await db.query('UPDATE dispatch_workers SET worker=$2 WHERE workspace_id=$1', [ws, laptop]);
  await db.query(`UPDATE mn_runs SET target_worker=$2, preferred_worker=$2,
    metadata=metadata||jsonb_build_object('workerHint',$2::text) WHERE workspace_id=$1`, [ws, laptop]);
  await expect(run(laptop)).resolves.toMatchObject({ ok: true });
  // 在原调用的异步上下文以外重试，仍须核对原请求的所有附加来源。
  const timer = AsyncLocalStorage.snapshot();
  const sent = vi.fn();
  request.mockImplementationOnce(async req => {
    await db.query("UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2", [ws, source]);
    await timer(send, req);
    sent();
    return receipt;
  });
  await expect(run(laptop)).rejects.toThrow(/unavailable/);
  expect(sent).not.toHaveBeenCalled();
  await db.query("UPDATE assets SET is_hidden=false, confidentiality='secret' WHERE workspace_id=$1 AND id=$2", [ws, source]);
  await expect(run(laptop)).rejects.toThrow(/denied/);
  expect(request).toHaveBeenCalledTimes(2);
  expect((await audits()).map(a => a.item_ids)).toEqual([[owner.meetingId, source], [owner.meetingId, source]]);
});

it('重发前再次检查暂停状态，复用首次审计，已结束请求不能再发送', async () => {
  const owner = await seed('running');
  const sent = vi.fn();
  request.mockImplementationOnce(async req => {
    await send(req);
    sent();
    await db.query('UPDATE dispatch_workers SET paused=true WHERE workspace_id=$1', [ws]);
    await send(req);
    sent();
    return receipt;
  });
  await expect(withRunArchive({ runId: owner.runId }, () => withStagedWorkspace(owner, analyze)))
    .rejects.toThrow(/unavailable/);
  expect(sent).toHaveBeenCalledOnce();
  expect(await audits()).toHaveLength(1);
  expect(await slotFree()).toBe(true);
  await db.query('UPDATE dispatch_workers SET paused=false WHERE workspace_id=$1', [ws]);
  await expect(send(request.mock.calls[0][0])).rejects.toThrow(/revoked/);
});

it.each(['pause', 'hide', 'disable', 'cancel', 'replace'])('在途变更后拒收模型回执 (%s)', async change => {
  const owner = await seed('running');
  request.mockImplementationOnce(async () => {
    if (change === 'pause') await db.query('UPDATE dispatch_workers SET paused=true WHERE workspace_id=$1', [ws]);
    if (change === 'hide') await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1', [ws]);
    if (change === 'disable') await db.query('UPDATE kernel_bella_accounts SET enabled=false WHERE workspace_id=$1', [ws]);
    if (change === 'cancel') await db.query("UPDATE mn_runs SET state='cancelled' WHERE workspace_id=$1", [ws]);
    if (change === 'replace') await db.query("UPDATE mn_runs SET worker_id='replacement' WHERE workspace_id=$1", [ws]);
    return receipt;
  });
  await expect(withRunArchive({ runId: owner.runId }, () => withStagedWorkspace(owner, analyze)))
    .rejects.toThrow(/denied/);
  expect(request).toHaveBeenCalledOnce();
  expect(await audits()).toHaveLength(1);
  expect(await slotFree()).toBe(true);
});

it.each(['failed', 'retry'])('当前执行者仍能正常标记失败或重试 (%s)', async result => {
  const job = await seed();
  runStage.mockRejectedValueOnce(Error(result === 'failed' ? 'synthetic denied' : 'HTTP 503'));
  await drain(engine());
  const current = await row(job.runId);
  if (result === 'failed') {
    expect(current).toMatchObject({ state: 'failed', retry_count: 0 });
    expect(publish.mock.calls.map(([name]) => name)).toEqual(['mn.run.started', 'mn.run.failed']);
  } else {
    expect(current).toEqual({ state: 'queued', worker_id: null, retry_count: 1 });
    expect(publish.mock.calls.map(([name]) => name)).toEqual(['mn.run.started']);
  }
});

it.each(['success', 'failed', 'retry'])('旧执行者不能覆盖接管者的状态或发布终态事件 (%s)', async result => {
  const job = await seed();
  runStage.mockImplementationOnce(async () => {
    await analyze();
    await db.query("UPDATE mn_runs SET worker_id='replacement' WHERE workspace_id=$1 AND id=$2", [ws, job.runId]);
    if (result === 'failed') throw Error('synthetic denied');
    if (result === 'retry') throw Error('HTTP 503');
    return {} as staged.StagedRunResult;
  });
  await drain(engine());
  expect(await row(job.runId)).toEqual({ state: 'running', worker_id: 'replacement', retry_count: 0 });
  expect(publish.mock.calls.map(([name]) => name)).toEqual(['mn.run.started']);
});

it('事务启动后心跳过期，领取时按实际检查时间拒绝', async () => {
  const { runId } = await seed();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query("UPDATE dispatch_workers SET heartbeat=now()-interval '89.999 seconds' WHERE workspace_id=$1", [ws]);
    await client.query("SELECT pg_sleep(0.01)");
    expect(await claimMnRun(client, {
      runId, workerId: randomUUID(), node: beijing, dispatchInstance: instance, host:'test-mini', pid:11, failover:false,
    })).toBe(false);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

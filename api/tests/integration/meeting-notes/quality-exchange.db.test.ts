import { createHash, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyQualityTicket, type QualityPolicy, type Ticket } from '../../../src/scripts/qualityExchange.js';
import { BATCH_ID, WORKSPACE_ID, createMiniQualityRunner } from '../../../../scripts/quality-review-runner/mini.js';

// Keep the hard-coded quality schema inside an uncommitted transaction. Never reuse an existing schema.
const connectionString = process.env.TEST_DATABASE_URL?.trim();
if (!connectionString) throw Error('需要隔离的 TEST_DATABASE_URL');
const client = new Client({ connectionString, options: '-c search_path=pg_temp,pg_catalog' });
const query = (sql: string, args?: unknown[]) => client.query(sql, args);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const account = hash(randomUUID());
const workspace = WORKSPACE_ID;
const vendorModel = 'glm-5.3-flash';
const policy: QualityPolicy = { target: 'laptop-worker', workspaceId: workspace, instance: randomUUID(), online: () => true };
const reviews = 'mn_archive_quality.reviews';
const repairs = 'mn_archive_quality.staged_repairs';
let ticket: Ticket;

beforeAll(async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('Unexpected network request'); }));
  await client.connect();
  await query('BEGIN');
  await query("SET LOCAL lock_timeout='2s'");
  await query('CREATE SCHEMA mn_archive_quality');
  await query(`
    CREATE TEMP TABLE assets(id text PRIMARY KEY, workspace_id uuid, metadata jsonb, content text,
      is_hidden boolean, is_deleted boolean, confidentiality text);
    CREATE TEMP TABLE dispatch_workers(workspace_id uuid, worker text, instance uuid, paused boolean,
      features text[], heartbeat timestamptz);
    CREATE TEMP TABLE kernel_bella_accounts(workspace_id uuid, enabled boolean, account_id text);
    CREATE TEMP TABLE mn_runs(id uuid, workspace_id uuid, metadata jsonb, target_worker text, state text,
      scope_kind text, scope_id uuid, axis text, sub_dims text[], preset text, triggered_by text, started_at timestamptz);
    CREATE TABLE ${reviews}(workspace_id uuid, batch_id text, meeting_id uuid, pass text,
      source_hash text, analysis_hash text, input_hash text, input jsonb,
      state text, lease_owner text, lease_until timestamptz, attempts integer, updated_at timestamptz,
      result jsonb, usage jsonb, error_code text, PRIMARY KEY(workspace_id, batch_id, meeting_id, pass, input_hash));
    CREATE TABLE ${repairs}(workspace_id uuid, batch_id text, meeting_id uuid, run_id uuid,
      source_hash text, analysis_hash text, review_input_hash text, input jsonb,
      state text, lease_owner text, lease_until timestamptz, attempts integer, updated_at timestamptz,
      result jsonb, usage jsonb, error_code text, PRIMARY KEY(workspace_id, batch_id, meeting_id, run_id));
  `);
});
afterAll(async () => {
  try { await query('ROLLBACK'); } finally { await client.end(); vi.unstubAllGlobals(); }
});
beforeEach(async () => {
  await query('SAVEPOINT fixture');
  const meetingId = randomUUID();
  const source = 'synthetic source';
  const { rows: [asset] } = await query(`INSERT INTO assets(id, workspace_id, content, metadata, confidentiality)
    VALUES ($1,$2,$3,'{"analysis":{"label":"fixture"}}','internal') RETURNING (metadata->'analysis')::text AS analysis`,
    [meetingId, workspace, source]);
  await query("INSERT INTO dispatch_workers VALUES ($1,$2,$3,false,'{meeting}',clock_timestamp())",
    [workspace, policy.target, policy.instance]);
  await query('INSERT INTO kernel_bella_accounts VALUES ($1,true,$2)', [workspace, account]);
  ticket = { kind: 'review', owner: randomUUID(), workspaceId: workspace, meetingId, runId: randomUUID(),
    sourceHash: hash(source), analysisHash: hash(asset.analysis), inputHash: hash(randomUUID()), pass: 'before', batchId: BATCH_ID };
  await query(`INSERT INTO ${reviews}(workspace_id,batch_id,meeting_id,pass,source_hash,analysis_hash,input_hash,input,
    state,lease_owner,lease_until) VALUES ($1,$2,$3,'before',$4,$5,$6,'{"scope":"in_scope"}','running',$7,now()+interval '10 min')`,
    [workspace, BATCH_ID, meetingId, ticket.sourceHash, ticket.analysisHash, ticket.inputHash, ticket.owner]);
});
afterEach(async () => {
  await query('ROLLBACK TO SAVEPOINT fixture');
  await query('RELEASE SAVEPOINT fixture');
  vi.unstubAllEnvs();
});

async function seedRepair() {
  await query(`UPDATE ${reviews} SET state='done',lease_owner=NULL,lease_until=NULL`);
  await query(`INSERT INTO ${repairs}(workspace_id,batch_id,meeting_id,run_id,source_hash,analysis_hash,review_input_hash,input,
    state,lease_owner,lease_until,attempts)
    SELECT workspace_id,batch_id,meeting_id,$1,source_hash,analysis_hash,input_hash,input,'running',$2,now()+interval '10 min',1
    FROM ${reviews}`, [ticket.runId, ticket.owner]);
  ticket = { ...ticket, kind: 'staged', pass: undefined };
}

function verify(t: Ticket = ticket, policyOverride: Partial<QualityPolicy> = {}, accountId: string | null = account) {
  return verifyQualityTicket({ query }, t, { ...policy, ...policyOverride }, accountId);
}

describe.each(['review', 'staged'] as const)('%s 质检票据', kind => {
  const table = kind === 'review' ? reviews : repairs;
  beforeEach(async () => {
    if (kind === 'staged') await seedRepair();
    await expect(verify()).resolves.toBeUndefined();
  });

  it('只接受原批次、匹配的票、工作区、账号、实例和在线笔记本', async () => {
    await expect(verify(ticket, {}, null)).resolves.toBeUndefined();
    for (const change of [
      { workspaceId: randomUUID() }, { batchId: 'unauthorized' }, { owner: randomUUID() },
      { meetingId: randomUUID() }, { inputHash: hash('other') }, { sourceHash: hash('other') },
      { analysisHash: hash('other') }, kind === 'staged' ? { runId: randomUUID() } : { pass: 'after' },
    ]) await expect(verify({ ...ticket, ...change })).rejects.toThrow(/quality/);
    await expect(verify(ticket, {}, hash('other'))).rejects.toThrow(/quality/);
    for (const change of [
      { target: 'volcano-beijing' }, { instance: randomUUID() }, { workspaceId: randomUUID() }, { online: () => false },
      { online: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) },
    ]) await expect(verify(ticket, change)).rejects.toThrow(/quality/);
  });

  it.each([
    [table, "state='done'"], [table, "lease_owner='replacement'"], [table, 'lease_until=NULL'],
    [table, "lease_until=now()-interval '1 second'"], [table, 'workspace_id=gen_random_uuid()'],
    ['assets', "content='edited'"], ['assets', "metadata='{}'"], ['assets', 'workspace_id=gen_random_uuid()'],
    ['assets', 'is_hidden=true'], ['assets', 'is_deleted=true'], ['assets', "confidentiality='restricted'"],
    ['assets', "metadata=metadata||'{\"archived\":true}'::jsonb"],
    ['dispatch_workers', 'paused=true'], ['dispatch_workers', 'workspace_id=gen_random_uuid()'],
    ['dispatch_workers', 'instance=gen_random_uuid()'], ['dispatch_workers', "worker='volcano-beijing'"],
    ['dispatch_workers', "features='{library}'"], ['dispatch_workers', "heartbeat=now()-interval '91 seconds'"],
    ['kernel_bella_accounts', 'enabled=false'], ['kernel_bella_accounts', 'workspace_id=gen_random_uuid()'],
    [reviews, "input='{}'"], [reviews, "input_hash='changed'"], [reviews, "pass='after'"],
  ])('拒绝 %s 的变更 %s', async (name, update) => {
    await query(`UPDATE ${name} SET ${update}`);
    await expect(verify()).rejects.toThrow('quality lease expired');
    if (name === 'kernel_bella_accounts') await expect(verify(ticket, {}, null)).rejects.toThrow('quality lease expired');
  });

  it('新鲜度按实际查验时间计算，拒绝事务中途过期的心跳', async () => {
    await query("UPDATE dispatch_workers SET heartbeat=now()-interval '90 seconds'+interval '1 microsecond'");
    const row = (await query("SELECT heartbeat<clock_timestamp()-interval '90 seconds' AS stale FROM dispatch_workers")).rows[0];
    expect(row.stale).toBe(true);
    await expect(verify()).rejects.toThrow('quality lease expired');
  });

  it('事务开始后已过期的租约也必须拒绝', async () => {
    await query(`UPDATE ${table} SET lease_until=now()+interval '1 microsecond'`);
    const row = (await query(`SELECT lease_until < clock_timestamp() AS expired FROM ${table}`)).rows[0];
    expect(row.expired).toBe(true);
    await expect(verify()).rejects.toThrow('quality lease expired');
  });
});

it.each(["state='failed'", "source_hash='other'", "analysis_hash='other'", 'workspace_id=gen_random_uuid()',
  'meeting_id=gen_random_uuid()', "batch_id='other'"])('staged 依赖同版且已完成的初评，拒绝 %s', async update => {
  await seedRepair();
  await query(`UPDATE ${reviews} SET ${update}`);
  await expect(verify()).rejects.toThrow('quality lease expired');
});

// The Mini runner owns short BEGIN/COMMIT (and dry-run ROLLBACK) blocks. Use real PG savepoints
// for each nested transaction so all DDL, claims and writes stay inside the outer rollback.
function harness(onGenerate?: () => Promise<void>) {
  for (const [name, value] of Object.entries({
    WORKER_EXCHANGE_TARGET: policy.target, WORKER_ID: 'local-mac', MN_ARCHIVE_BATCH_ID: BATCH_ID,
    MN_STAGED_LLM: 'claude-cli', MN_STAGED_CLAUDE_MODEL: vendorModel,
  })) vi.stubEnv(name, value);
  const free = vi.fn();
  const release = vi.fn();
  const connect = async () => ({
    release,
    async query(sql: string, args?: unknown[]) {
      switch (sql.trim().toUpperCase()) {
        case 'BEGIN': return query('SAVEPOINT mini_ticket');
        case 'COMMIT': return query('RELEASE SAVEPOINT mini_ticket');
        case 'ROLLBACK':
          await query('ROLLBACK TO SAVEPOINT mini_ticket');
          return query('RELEASE SAVEPOINT mini_ticket');
        default: return query(sql, args);
      }
    },
  });
  const generate = vi.fn(async (_system: string, _prompt: string) => {
    await onGenerate?.();
    return JSON.stringify({
      schema: 1, issues: [], proposals: { participants: [], topics: [], tensions: [], beliefs: [] },
      dimensions: Object.fromEntries(['participants','topics','tensions','beliefs']
        .map(k => [k, { status: 'ok', reason: 'synthetic' }])),
    });
  });
  const runStaged = vi.fn(async () => ({
    stage0: {}, stage5: { stats: { analysis: 'written' }, analysis: { summary: { topic: 'fixture' } } },
  }));
  const checked: Ticket[] = [];
  const runner = createMiniQualityRunner({
    pool: { connect, query }, instance: policy.instance, online: policy.online, runStaged, generate,
    queue: { stats: () => ({ running: 0, pending: 0, concurrency: 2 }), reserveBackground: () => free },
    async withTicket(t, run) {
      await verify(t);
      checked.push(t);
      return run();
    },
    takeBellaUsage: () => ({ models: { [vendorModel]: 1 }, fallback429: 0, fallback529: 0 }),
  });
  return { runner, generate, runStaged, checked, free, release };
}

it.each(['before', 'after'])('Mini 领取 %s，实查票据后提交模拟审读结果，清理租约和槽位', async pass => {
  await query(`UPDATE ${reviews} SET pass=$1,state='queued',lease_owner=NULL,lease_until=NULL`, [pass]);
  const { runner, checked, generate, runStaged, free, release } = harness();
  await Promise.all([runner.tick(), runner.tick()]);
  await runner.stop();
  expect(checked).toEqual([expect.objectContaining({
    kind: 'review', pass, meetingId: ticket.meetingId, owner: expect.stringMatching(/^quality-mini:/),
    sourceHash: ticket.sourceHash, analysisHash: ticket.analysisHash, inputHash: ticket.inputHash,
  })]);
  expect(generate).toHaveBeenCalledOnce();
  expect(generate.mock.calls[0][1]).toContain('synthetic source');
  expect(runStaged).not.toHaveBeenCalled();
  const row = (await query(`SELECT * FROM ${reviews}`)).rows[0];
  expect(row).toMatchObject({
    attempts: 1, state: 'done', lease_owner: null, lease_until: null, error_code: null,
    result: { coverage: { complete: true, lineCount: 1 }, schema: 1 },
    usage: { calls: 1, models: { [vendorModel]: 1 }, receiptsMissing: false, hostSource: 'exchange' },
  });
  expect(free).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

it.each([
  [reviews, "lease_owner='replacement'"], [reviews, "lease_until=clock_timestamp()-interval '1 second'"],
  [reviews, "input_hash='other'"], ['assets', "content='new source'"], ['assets', "metadata='{}'"],
  ['dispatch_workers', 'paused=true'], ['kernel_bella_accounts', 'enabled=false'],
])('审读调用期间 %s 的 %s 使迟到交付失效', async (table, update) => {
  await query(`UPDATE ${reviews} SET state='queued',lease_owner=NULL,lease_until=NULL`);
  const { runner, generate, free } = harness(async () => { await query(`UPDATE ${table} SET ${update}`); });
  await runner.tick();
  await runner.stop();
  expect(generate).toHaveBeenCalledOnce();
  const row = (await query(`SELECT state,result,usage FROM ${reviews}`)).rows[0];
  expect(row).toEqual({ state: 'running', result: null, usage: null });
  expect(free).toHaveBeenCalledOnce();
});

it('Mini 领取 staged，回滚模拟运行，仅交付候选且保持原审读记录', async () => {
  await seedRepair();
  await query(`UPDATE ${repairs} SET state='queued',lease_owner=NULL,lease_until=NULL,attempts=0`);
  const { runner, checked, generate, runStaged, free, release } = harness();
  await runner.tick();
  await runner.stop();
  expect(checked).toEqual([expect.objectContaining({
    kind: 'staged', meetingId: ticket.meetingId, runId: ticket.runId, owner: expect.stringMatching(/^quality-mini:/),
  })]);
  expect(runStaged).toHaveBeenCalledOnce();
  expect(generate).not.toHaveBeenCalled();
  expect((await query('SELECT * FROM mn_runs')).rows).toEqual([]);
  expect((await query(`SELECT state FROM ${reviews}`)).rows).toEqual([{ state: 'done' }]);
  expect((await query(`SELECT * FROM ${repairs}`)).rows[0]).toMatchObject({
    state: 'done', attempts: 1, lease_owner: null, lease_until: null, error_code: null,
    result: { mode: 'staged', analysis: { summary: { topic: 'fixture' } } },
    usage: { models: { [vendorModel]: 1 }, receiptsMissing: false, hostSource: 'exchange' },
  });
  expect(free).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledTimes(2);
});

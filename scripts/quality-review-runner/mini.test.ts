import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMiniQualityRunner, type QualityTicket } from './mini.js';

const ws = '61307c1b-f493-45d2-803d-1250ad26c14c';
const batch = '20261208-laptop';
const sample = {
  batch_id: batch, meeting_id: randomUUID(), run_id: randomUUID(), pass: 'after', attempts: 1,
  input_hash: 'a'.repeat(64), review_input_hash: 'b'.repeat(64), source_hash: 'c'.repeat(64),
  analysis_hash: 'd'.repeat(64), input: { scope: 'in_scope' },
};
const valid = JSON.stringify({
  schema: 1, coverage:{lineCount:1, segments:1, complete:true},
  dimensions: Object.fromEntries(['participants','topics','tensions','beliefs'].map(k => [k, { status:'ok', reason:'synthetic' }])),
  proposals: { participants: [], topics: [], tensions: [], beliefs: [] }, issues: [],
});

beforeEach(() => {
  for (const [name, value] of Object.entries({
    MN_QR_CAPACITY: '5', WORKER_EXCHANGE_TARGET: 'laptop-worker', WORKER_ID: 'local-mac', MN_ARCHIVE_BATCH_ID: batch,
    MN_STAGED_LLM: 'claude-cli', MN_STAGED_CLAUDE_MODEL: 'glm-5.3-flash', MN_STAGED_REPLAY_MAX: '0',
  })) vi.stubEnv(name, value);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

function setup(kind: 'review' | 'staged' | 'idle' = 'review') {
  const events: string[] = [];
  const instance = randomUUID();
  const flags = { live: true, running: 0, pending: 0, expired: false, badHash: false, busy: false, pauseDuringClaim: false, noCapacity: false, missingAnchor: false };
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    const reply = (row?: object) => ({ rowCount: row ? 1 : 0, rows: row ? [row] : [] });
    if (sql.includes('AS has_review')) return reply({has_review:kind==='review',has_staged:kind==='staged'});
    if (sql.includes('pg_try_advisory_xact_lock')) return reply({got:true});
    if (sql.includes('count(*)')) return reply({n:flags.noCapacity ? 5 : 0, active:0, queued:0});
    if (sql.includes('WITH cand')) { events.push('claimed'); if (flags.pauseDuringClaim) flags.live=false; return reply(sample); }
    if (sql.includes('FROM assets WHERE')) return reply({content:'synthetic source', sh:flags.badHash?'x':sample.source_hash, ah:sample.analysis_hash});
    if (sql.includes('SELECT 1 FROM mn_archive_quality.reviews')) return reply(flags.missingAnchor ? undefined : {});
    if (sql.includes("SET state='done'")) { events.push('done'); return reply(flags.expired?undefined:{}); }
    if (sql.includes("SET state='stale'")) events.push('stale');
    if (sql === 'ROLLBACK') events.push('rollback');
    if (sql.includes('INSERT INTO mn_runs')) events.push('insert');
    return reply({});
  });
  const release = vi.fn();
  const pool = { query, connect:vi.fn(async () => ({query,release})) };
  const free = vi.fn();
  const queue = {
    stats: () => ({ running:flags.running, pending:flags.pending, concurrency:5 }),
    reserveBackground: vi.fn(() => flags.busy ? null : free),
  };
  const generate = vi.fn(async () => valid);
  const runStaged = vi.fn(async () => ({
    stage0: {}, stage5: { stats:{analysis:'written'}, analysis:{ summary:{} } },
  }));
  const seen: QualityTicket[] = [];
  const options = {
    stopFile: undefined as string | undefined, pool, queue, instance, online: () => flags.live, generate, runStaged,
    withTicket: async <T>(ticket: QualityTicket, run: () => Promise<T>) => {
      seen.push(ticket);
      events.push('guard');
      return run();
    },
    takeBellaUsage: () => ({models:{'glm-5.3-flash':1},fallback429:0,fallback529:0}),
  };
  return { options, events, flags, seen, query, free, release, runner:createMiniQualityRunner(options) };
}

it('空闲轮询只读资格，不借用槽或连接，不修改环境', async () => {
  const before = { ...process.env };
  const { runner, options, query } = setup('idle');
  await runner.tick();
  expect(query).toHaveBeenCalledOnce();
  const [sql, args] = query.mock.calls[0];
  expect(sql).toContain('dispatch_workers');
  expect(sql).toContain('NOT paused');
  expect(args).toEqual(expect.arrayContaining([batch, ws, options.instance]));
  expect(options.queue.reserveBackground).not.toHaveBeenCalled();
  expect(options.pool.connect).not.toHaveBeenCalled();
  expect({ ...process.env }).toEqual(before);
});

it('其他批次、其他节点、离线、排队、忙碌和停止都不能收票', async () => {
  const { runner, flags, query } = setup();
  for (const [name,value] of [['WORKER_EXCHANGE_TARGET','volcano-beijing'], ['MN_ARCHIVE_BATCH_ID','unapproved'], ['MN_STAGED_CLAUDE_MODEL','other'], ['MN_QR_CAPACITY','0'], ['MN_QR_CAPACITY','NaN']]) {
    const original = process.env[name];
    vi.stubEnv(name,value);
    await runner.tick();
    vi.stubEnv(name,original!);
  }
  flags.live=false;
  await runner.tick();
  Object.assign(flags,{live:true,running:1});
  await runner.tick();
  Object.assign(flags,{running:0,pending:1});
  await runner.tick();
  flags.pending=0;
  await runner.stop();
  await runner.tick();
  expect(query).not.toHaveBeenCalled();
});

it('复检共用并发槽，重复轮询只领一次，使用原哈希、工单归属和审读校验', async () => {
  const { runner, options, seen, query, free, events } = setup();
  await Promise.all([runner.tick(),runner.tick(),runner.tick()]);
  expect(seen).toEqual([expect.objectContaining({
    kind:'review', workspaceId:ws, batchId:batch, meetingId:sample.meeting_id, inputHash:sample.input_hash,
    sourceHash:sample.source_hash, analysisHash:sample.analysis_hash, pass:'after', owner:expect.any(String),
  })]);
  expect(options.generate).toHaveBeenCalledOnce();
  expect(options.runStaged).not.toHaveBeenCalled();
  expect(events).toEqual(['claimed','guard','done']);
  expect(free).toHaveBeenCalledOnce();
  const claim = query.mock.calls.find(([sql]) => sql.includes('WITH cand'))!;
  expect(claim[0]).toContain('FOR UPDATE SKIP LOCKED');
  expect(claim[1]).toContain(options.instance);
  const cas = query.mock.calls.find(([sql]) => sql.includes("SET state='done'"))!;
  expect(cas[1]).toEqual(expect.arrayContaining([ws, seen[0].owner, sample.input_hash, sample.source_hash, sample.analysis_hash]));
  expect(cas[0]).toMatch(/lease_until\s*>\s*clock_timestamp\(\)/);
});

it('源哈希漂移不触碰模型，槽位抢占失败不领取', async () => {
  const { runner, options, events, flags, free } = setup();
  flags.busy=true;
  await runner.tick();
  expect(options.pool.connect).not.toHaveBeenCalled();
  Object.assign(flags,{busy:false,badHash:true});
  await runner.tick();
  expect(events).toEqual(['claimed','stale']);
  expect(options.generate).not.toHaveBeenCalled();
  expect(free).toHaveBeenCalledOnce();
});

it('整篇修复绑定原 run_id 及锚点，在事务回滚后才提交候选', async () => {
  const { runner, options, seen, release, events, free } = setup('staged');
  await runner.tick();
  expect(seen).toEqual([expect.objectContaining({
    kind:'staged', inputHash:sample.review_input_hash, runId:sample.run_id, meetingId:sample.meeting_id,
  })]);
  expect(options.runStaged).toHaveBeenCalledWith(expect.objectContaining({
    query:expect.any(Function), runId:sample.run_id, meetingId:sample.meeting_id, counter:expect.any(Object),
  }));
  expect(events).toEqual(['claimed','insert','guard','rollback','done']);
  expect(release).toHaveBeenCalledTimes(2);
  expect(free).toHaveBeenCalledOnce();
});

it('停止等待在途工作完成，错误信息不写入日志或票据', async () => {
  const { runner, options, free, query } = setup();
  const log = vi.spyOn(console,'log').mockImplementation(() => {});
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release=resolve; });
  options.generate.mockImplementation(async () => {
    await wait;
    throw Object.assign(Error('synthetic private failure'),{code:'synthetic private code'});
  });
  const first = runner.tick();
  await vi.waitFor(() => expect(options.generate).toHaveBeenCalledOnce());
  const stopping = runner.stop();
  expect(free).not.toHaveBeenCalled();
  release();
  await Promise.all([first,stopping,runner.tick()]);
  expect(free).toHaveBeenCalledOnce();
  expect(JSON.stringify([log.mock.calls,query.mock.calls])).not.toContain('synthetic private');
});

it('暂停文件存在不轮询，成功领取后离线必须回滚领取事务', async () => {
  const { runner, options, flags, events, query, free } = setup();
  options.stopFile = fileURLToPath(new URL('./package.json',import.meta.url));
  await runner.tick();
  expect(query).not.toHaveBeenCalled();
  options.stopFile = undefined;
  flags.pauseDuringClaim = true;
  await runner.tick();
  expect(events).toEqual(['claimed','rollback']);
  expect(options.generate).not.toHaveBeenCalled();
  expect(free).toHaveBeenCalledOnce();
});

it('容量锁内已占满时，不领取也不执行整篇修复', async () => {
  const { runner, options, flags, events, free } = setup('staged');
  flags.noCapacity = true;
  await runner.tick();
  expect(events).toEqual(['rollback']);
  expect(options.runStaged).not.toHaveBeenCalled();
  expect(free).toHaveBeenCalledOnce();
});

it.each(['review','staged'] as const)('%s 验收要求租约未过期、未暂停且资产仍可见，CAS 落空不再写回', async kind => {
  const { runner, flags, options, query, free } = setup(kind);
  flags.expired = true;
  await runner.tick();
  for (const [text, bind = []] of query.mock.calls) {
    const placeholders = [...new Set([...text.matchAll(/\$(\d+)/g)].map(m => Number(m[1])))].sort((a,b) => a-b);
    expect(placeholders).toEqual(Array.from({length:bind.length},(_,i) => i+1));
  }
  const done = query.mock.calls.filter(([sql]) => sql.includes("SET state='done'"));
  expect(done).toHaveLength(1);
  const [sql, args] = done[0];
  expect(sql).toContain('lease_until>clock_timestamp()');
  expect(sql).toContain('NOT paused');
  expect(sql).toContain('is_hidden IS NOT TRUE');
  expect(sql).toContain('is_deleted IS NOT TRUE');
  expect(args).toContain(options.instance);
  expect(args).toContain(kind === 'review' ? sample.input_hash : sample.review_input_hash);
  expect(query.mock.calls.at(-1)).toEqual(done[0]);
  expect(free).toHaveBeenCalledOnce();
});

it('整篇执行失败先回滚，清理连接并且只记录固定错误类别', async () => {
  const { runner, options, events, query, free, release } = setup('staged');
  options.runStaged.mockRejectedValueOnce(Object.assign(Error('synthetic private message'),{code:'synthetic private code'}));
  await runner.tick();
  expect(events).toEqual(['claimed','insert','guard','rollback']);
  expect(query.mock.calls.at(-1)?.[1]).toContain('pipeline_error');
  expect(JSON.stringify(query.mock.calls)).not.toContain('synthetic private');
  expect(release).toHaveBeenCalledTimes(2);
  expect(free).toHaveBeenCalledOnce();
});

it('结构补正仍用同一张票授权并沿用审读 runId，成功后合并两次用量', async () => {
  const { runner, options, seen, query, free } = setup();
  options.generate.mockResolvedValueOnce(JSON.stringify({schema:1}));
  await runner.tick();
  expect(seen).toHaveLength(2);
  expect(seen[0]).toEqual(seen[1]);
  const done = query.mock.calls.find(([sql]) => sql.includes("SET state='done'"))!;
  expect(JSON.parse(done[1]![6])).toMatchObject({
    hostSource:'exchange', models:{'glm-5.3-flash':2}, calls:2, receiptsMissing:false,
  });
  expect(free).toHaveBeenCalledOnce();
});

it('修复工单没有匹配的 before 行时不进入模型和临时分析事务', async () => {
  const { runner, options, flags, events, query, free } = setup('staged');
  flags.missingAnchor = true;
  await runner.tick();
  expect(events).toEqual(['claimed']);
  expect(options.runStaged).not.toHaveBeenCalled();
  expect(query.mock.calls.at(-1)?.[1]).toContain('no_matching_before_review');
  expect(free).toHaveBeenCalledOnce();
});

it('领取数据库暂时不可用时释放预留，下一轮可继续领取', async () => {
  const { runner, options, free, events } = setup();
  options.pool.connect.mockRejectedValueOnce(Error('unavailable'));
  await expect(runner.tick()).rejects.toThrow('unavailable');
  expect(free).toHaveBeenCalledOnce();
  await runner.tick();
  expect(events).toEqual(['claimed','guard','done']);
  expect(free).toHaveBeenCalledTimes(2);
});

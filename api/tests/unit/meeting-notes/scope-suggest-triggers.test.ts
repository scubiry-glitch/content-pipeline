/** ADR-006 阶段 2b：分组建议的触发——单场会议分析完成后、每日重整之后 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const repo = vi.hoisted(() => ({ refreshScopeSuggestions: vi.fn() }));
vi.mock('../../../src/modules/meeting-notes/scope/suggestRepository.js', () => repo);

const reconcile = vi.hoisted(()=>vi.fn());
vi.mock('../../../src/modules/meeting-notes/scope/autoScope.js',()=>({reconcileTags:reconcile}));
import {
  enqueueScopeFeedback, registerScopeFeedback,
  registerScopeSuggestOnRunCompleted,
  runScopeSuggestAll,
} from '../../../src/modules/meeting-notes/scope/suggestTriggers.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const M1 = '11111111-1111-4111-8111-111111111111';

function bus() {
  const handlers: Record<string, (p: unknown) => Promise<void>> = {};
  return {
    subscribe: vi.fn((name: string, fn: (p: unknown) => Promise<void>) => { handlers[name] = fn; }),
    fire: (name: string, p: unknown) => handlers[name](p),
  };
}
const txDb = { query: vi.fn() };
const txCalls = vi.fn();
const tx = async <T>(ws: string, fn: (db: typeof txDb) => Promise<T>) => {
  txCalls(ws,fn);
  return fn(txDb);
};
const loadLines = vi.fn();

describe('分析完成后为该场会议生成建议', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repo.refreshScopeSuggestions.mockResolvedValue({ meetings: 1, suggested: 1, written: 2, removed: 0, rows: [] });
  });

  const setup = (row: object | undefined, run: {scope:{kind:string;id:string}} | null = { scope: { kind: 'meeting', id: M1 } }) => {
    const b = bus();
    const db = { query: vi.fn(async () => ({ rows: row ? [row] : [] })) };
    const logError = vi.fn();
    let clock = 1_000_000;
    registerScopeSuggestOnRunCompleted(b, db, async () => run, { tx, loadLines, logError, now: () => clock });
    return { b, db, logError, advance: (ms: number) => { clock += ms; } };
  };

  it('会议级运行完成 → 在该会议所属工作区里只刷新这一场', async () => {
    const { b } = setup({ ws: WS, bound_kinds: 0 });
    await b.fire('mn.run.completed', { runId: 'r1' });
    expect(txCalls).toHaveBeenCalledWith(WS, expect.any(Function));
    expect(repo.refreshScopeSuggestions).toHaveBeenCalledWith(txDb, WS, expect.objectContaining({
      source: 'meeting', apply: true, meetingIds: [M1], loadLines,
    }));
  });

  it('项目和相关方都已挂上 → 不算', async () => {
    const { b } = setup({ ws: WS, bound_kinds: 2 });
    await b.fire('mn.run.completed', { runId: 'r1' });
    expect(repo.refreshScopeSuggestions).not.toHaveBeenCalled();
  });

  it('非会议级运行、找不到运行或会议 → 不算', async () => {
    await setup({ ws: WS, bound_kinds: 0 }, { scope: { kind: 'project', id: 'p1' } }).b.fire('mn.run.completed', { runId: 'r1' });
    await setup({ ws: WS, bound_kinds: 0 }, null).b.fire('mn.run.completed', { runId: 'r1' });
    await setup(undefined).b.fire('mn.run.completed', { runId: 'r1' });
    expect(repo.refreshScopeSuggestions).not.toHaveBeenCalled();
  });

  it('同一场会议一分钟内连续多次运行完成，只算一次', async () => {
    const { b, advance } = setup({ ws: WS, bound_kinds: 1 });
    await b.fire('mn.run.completed', { runId: 'r1' });
    advance(30_000);
    await b.fire('mn.run.completed', { runId: 'r2' });
    expect(repo.refreshScopeSuggestions).toHaveBeenCalledTimes(1);
    advance(31_000);
    await b.fire('mn.run.completed', { runId: 'r3' });
    expect(repo.refreshScopeSuggestions).toHaveBeenCalledTimes(2);
  });

  it('出错只记日志，不往外抛', async () => {
    repo.refreshScopeSuggestions.mockRejectedValue(new Error('boom'));
    const { b, logError } = setup({ ws: WS, bound_kinds: 0 });
    await expect(b.fire('mn.run.completed', { runId: 'r1' })).resolves.toBeUndefined();
    expect(logError).toHaveBeenCalledWith(expect.any(Error), expect.stringContaining(M1.slice(0, 8)));
  });
});

describe('每日：逐个有会议的工作区刷新', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    txDb.query.mockReset();
    reconcile.mockReset();
    repo.refreshScopeSuggestions.mockReset();
  });

  it('逐区先抽取后回标，抽取部分失败或中断仍用已提交证据，并复查暂停状态', async () => {
    const events: string[] = [];
    const query = async () => ({ rows: ['a', 'b', 'c', 'd'].map((id) => ({ id })) });
    const logError = vi.fn();
    const refreshCandidates = async (ws: string) => {
      events.push('extract-' + ws);
      txDb.query.mockResolvedValue({ rows: [{ automatic: true, backfill: true, ready: true, paused: ws === 'd' }] });
      if (ws === 'b') throw Error('private');
      return ws === 'a' ? { error: 'private' } : {};
    };
    reconcile.mockImplementation((_db, ws) => events.push('back-' + ws));
    repo.refreshScopeSuggestions.mockImplementation(async (_db, ws) => {
      events.push('suggest-' + ws);
      return { suggested: 1, written: 1 };
    });
    const result = await runScopeSuggestAll(query, { tx, loadLines, logError, refreshCandidates });
    expect(events).toEqual([
      'extract-a', 'back-a', 'suggest-a', 'extract-b', 'back-b', 'suggest-b',
      'extract-c', 'back-c', 'suggest-c', 'extract-d',
    ]);
    expect(result).toEqual({ workspaces: 4, failed: 0, suggested: 3, written: 3 });
    expect(logError).toHaveBeenCalledTimes(2);
    expect(logError.mock.calls.flat().join(' ')).not.toContain('private');
  });

  it('一个工作区失败不影响其他', async () => {
    repo.refreshScopeSuggestions
      .mockResolvedValueOnce({ meetings: 3, suggested: 2, written: 4, removed: 1, rows: [] })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ meetings: 1, suggested: 0, written: 0, removed: 0, rows: [] });
    const query = vi.fn(async (_sql: string) => ({ rows: [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }] }));
    const logError = vi.fn();
    const r = await runScopeSuggestAll(query, { tx, loadLines, logError });
    expect(query.mock.calls[0][0]).toMatch(/FROM v_mn_meeting/);
    expect(repo.refreshScopeSuggestions.mock.calls.map((c) => [c[1], c[2].source])).toEqual([
      ['w1', 'nightly'], ['w2', 'nightly'], ['w3', 'nightly'],
    ]);
    expect(r).toEqual({ workspaces: 3, failed: 1, suggested: 2, written: 4 });
    expect(logError).toHaveBeenCalledTimes(1);
  });
});

describe('事务内登记人工反馈，提交后按最新策略重算', () => {
  const ready = { backfill:true, automatic: true, paused: false, ready: true, limited: false, outbox: true };
  beforeEach(() => {
    vi.clearAllMocks();
    txDb.query.mockReset();
    reconcile.mockReset();
  });
  it('只传工作区和版本，反馈与事件使用同一个事务', async () => {
    txDb.query
      .mockResolvedValueOnce({ rows: [ready] })
      .mockResolvedValueOnce({ rows: [{ id: 'event' }] })
      .mockResolvedValueOnce({ rows: [] });
    await enqueueScopeFeedback(txDb, WS);
    expect(txDb.query.mock.calls[1][0]).toContain('INSERT INTO kernel_outbox');
    expect(txDb.query.mock.calls[1][1].slice(0, 3)).toEqual([
      WS,
      'mn.scope.feedback',
      JSON.stringify({ version: 1 }),
    ]);
    expect(txDb.query.mock.calls[2][0]).toContain('pg_notify');
  });
  it('暂停或局部试点不登记，全量开关和事件表都必须就绪', async () => {
    for (const p of [
      { automatic: false },
      { paused: true },
      { ready: false },
      { limited: true },
      { outbox: false },
    ]) {
      txDb.query.mockResolvedValueOnce({ rows: [{ ...ready, ...p }] });
      await enqueueScopeFeedback(txDb, WS);
    }
    expect(txDb.query).toHaveBeenCalledTimes(5);
  });
  it('消费时复查开关，不回放旧标签、重跑分析或刷新建议', async () => {
    const b = bus();
    registerScopeFeedback(b, tx);
    const fire = () => b.fire('mn.scope.feedback', { workspaceId: WS, version: 1, meetingId: M1 });
    for (const p of [{ limited: true }, { paused: true }, { automatic: false }, { ready: false }]) {
      txDb.query.mockResolvedValueOnce({ rows: [{ ...ready, ...p }] });
      await fire();
    }
    expect(reconcile).not.toHaveBeenCalled();
    txDb.query.mockResolvedValueOnce({ rows: [ready] });
    await fire();
    expect(reconcile).toHaveBeenCalledWith(txDb, WS);
    expect(repo.refreshScopeSuggestions).not.toHaveBeenCalled();
  });
  it('无效事件不能触发，消费失败交由 outbox 重试', async () => {
    const b = bus();
    registerScopeFeedback(b, tx);
    for (const p of [{ workspaceId: WS }, { version: 1 }, { version: 1, workspaceId: 'wrong' }])
      await b.fire('mn.scope.feedback', p);
    expect(txCalls).not.toHaveBeenCalled();
    txDb.query.mockResolvedValueOnce({ rows: [ready] });
    reconcile.mockRejectedValueOnce(Error('retry'));
    await expect(b.fire('mn.scope.feedback', { workspaceId: WS, version: 1 })).rejects.toThrow('retry');
  });
});

it('手工重算只维护待审项，即使允许历史分类也不执行', async () => {
  const {refreshWorkspaceSuggestions}=await import('../../../src/modules/meeting-notes/scope/suggestTriggers.js');
  reconcile.mockReset();
  txDb.query.mockResolvedValue({rows:[{id:M1,automatic:true,backfill:true,ready:true}]});
  repo.refreshScopeSuggestions.mockResolvedValue({rows:[]});
  await refreshWorkspaceSuggestions(WS,{source:'manual',meetingIds:[M1,M1]},{tx,loadLines});
  expect(reconcile).not.toHaveBeenCalled();
  expect(repo.refreshScopeSuggestions).toHaveBeenLastCalledWith(txDb,WS,expect.objectContaining({meetingIds:[M1]}));
});

it('旧 scopes 开关单独存在时不回标，也不投递历史回标任务',async()=>{
 const policy={automatic:true,ready:true,outbox:true,limited:false};
 txDb.query.mockReset().mockResolvedValue({rows:[policy]});
 reconcile.mockReset();
 const {refreshWorkspaceSuggestions}=await import('../../../src/modules/meeting-notes/scope/suggestTriggers.js');
 await refreshWorkspaceSuggestions(WS,{source:'nightly'},{tx,loadLines});
 await enqueueScopeFeedback(txDb,WS);
 expect(reconcile).not.toHaveBeenCalled();
 expect(txDb.query.mock.calls.every(([sql])=>!sql.includes('INSERT'))).toBe(true);
});

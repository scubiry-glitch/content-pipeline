/** ADR-006 阶段 2b：分组建议的触发——单场会议分析完成后、每日重整之后 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const repo = vi.hoisted(() => ({ refreshScopeSuggestions: vi.fn() }));
vi.mock('../../../src/modules/meeting-notes/scope/suggestRepository.js', () => repo);

import {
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
const tx = vi.fn(async (_ws: string, fn: (db: unknown) => Promise<unknown>) => fn(txDb));
const loadLines = vi.fn();

describe('分析完成后为该场会议生成建议', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repo.refreshScopeSuggestions.mockResolvedValue({ meetings: 1, suggested: 1, written: 2, removed: 0, rows: [] });
  });

  const setup = (row: object | undefined, run: object | null = { scope: { kind: 'meeting', id: M1 } }) => {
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
    expect(tx).toHaveBeenCalledWith(WS, expect.any(Function));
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
  beforeEach(() => vi.clearAllMocks());

  it('一个工作区失败不影响其他', async () => {
    repo.refreshScopeSuggestions
      .mockResolvedValueOnce({ meetings: 3, suggested: 2, written: 4, removed: 1, rows: [] })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ meetings: 1, suggested: 0, written: 0, removed: 0, rows: [] });
    const query = vi.fn(async () => ({ rows: [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }] }));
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

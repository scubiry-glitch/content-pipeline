import { describe, expect, it, vi } from 'vitest';
import { isPidAlive, reapableOrphans } from '../../../src/modules/meeting-notes/runs/startupOrphans.js';
import { RunEngine } from '../../../src/modules/meeting-notes/runs/runEngine.js';

// 启动孤儿清理：API 与 worker 在同一台机器上各是一个进程。
// API 重启时，worker 正在执行的 run 也满足「本机 + 开始超过 30 秒」，不能被标成失败。
describe('isPidAlive', () => {
  it('当前进程自己算活着；超出取值范围的进程号算不存在', () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(99_999_999)).toBe(false);
  });

  it('不是正整数的进程号一律算不存在', () => {
    expect(isPidAlive(0)).toBe(false);
    expect(isPidAlive(-1)).toBe(false);
    expect(isPidAlive(1.5)).toBe(false);
  });
});

describe('reapableOrphans', () => {
  const row = (id: string, apiPid: string | null) => ({ id, apiPid });

  it('没记执行进程号的旧行照收；记了且进程还活着的不收；进程已不在的照收', () => {
    const alive = new Set([11]);
    expect(reapableOrphans([row('old', null), row('live', '11'), row('gone', '12')], (pid) => alive.has(pid))).toEqual([
      'old',
      'gone',
    ]);
  });

  it('执行进程号不是正整数的，当作没记录', () => {
    expect(reapableOrphans([row('a', ''), row('b', 'abc'), row('c', '0'), row('d', '-3')], () => true)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });
});

describe('RunEngine.reapPriorOrphans', () => {
  function make(candidates: Array<{ id: string; apiPid: string | null }>) {
    const isUpdate = (sql: string) => /^\s*UPDATE/.test(sql);
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      if (isUpdate(sql)) {
        const ids = params?.[2] as string[];
        return { rows: ids.map((id) => ({ id, resumable: id === 'resumable' })), rowCount: ids.length };
      }
      return { rows: candidates };
    });
    const publish = vi.fn(async (_event: string, _payload: unknown) => undefined);
    const engine = Object.create(RunEngine.prototype) as RunEngine;
    Object.assign(engine, { deps: { db: { query }, eventBus: { publish } }, processStartedAt: new Date() });
    return { engine, query, publish, isUpdate };
  }

  it('执行进程还活着的 run 不标失败；其余照常标失败并发事件', async () => {
    const { engine, query, publish, isUpdate } = make([
      { id: 'live', apiPid: String(process.pid) },
      { id: 'gone', apiPid: '99999999' },
      { id: 'resumable', apiPid: null },
    ]);
    const r = await engine.reapPriorOrphans();
    expect(r).toEqual({ failedRuns: 2, ids: ['gone', 'resumable'], resumableIds: ['resumable'] });
    const update = query.mock.calls.find(([sql]) => isUpdate(sql));
    expect(update?.[0]).toMatch(/state = 'running'/);
    expect(update?.[1]?.[2]).toEqual(['gone', 'resumable']);
    expect(publish.mock.calls.map(([event]) => event)).toEqual(['mn.run.failed', 'mn.run.failed']);
  });

  it('本机在跑的 run 都还由活着的进程执行时，不写库、不发事件', async () => {
    const { engine, query, publish, isUpdate } = make([{ id: 'live', apiPid: String(process.pid) }]);
    const r = await engine.reapPriorOrphans();
    expect(r).toEqual({ failedRuns: 0, ids: [], resumableIds: [] });
    expect(query.mock.calls.filter(([sql]) => isUpdate(sql))).toHaveLength(0);
    expect(publish).not.toHaveBeenCalled();
  });
});

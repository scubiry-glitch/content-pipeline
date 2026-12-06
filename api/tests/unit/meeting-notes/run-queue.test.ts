/**
 * runs/runQueue — 进程内 worker-pool（start(handler) 后 enqueue/完成都会 tick）
 */
import { describe, it, expect, vi } from 'vitest';
import { RunQueue } from '../../../src/modules/meeting-notes/runs/runQueue.js';

/** 手动控制完成时机的 handler */
function deferredHandler() {
  const started: string[] = [];
  const resolvers = new Map<string, () => void>();
  const handler = vi.fn((item: any) => new Promise<void>((resolve) => {
    started.push(item.id);
    resolvers.set(item.id, resolve);
  }));
  const finish = async (id: string) => { resolvers.get(id)!(); await new Promise((r) => setTimeout(r, 0)); };
  return { started, handler, finish };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('RunQueue', () => {
  it('未 start 时只入队不消费；start 后按 FIFO 消费', async () => {
    const q = new RunQueue(10);
    q.enqueue({ id: 'a', payload: 1, enqueuedAt: 0 });
    q.enqueue({ id: 'b', payload: 2, enqueuedAt: 1 });
    q.enqueue({ id: 'c', payload: 3, enqueuedAt: 2 });
    expect(q.stats().pending).toBe(3);
    const order: string[] = [];
    q.start(async (item) => { order.push(item.id); });
    await flush();
    expect(order).toEqual(['a', 'b', 'c']);
    expect(q.stats()).toEqual({ pending: 0, running: 0, concurrency: 10 });
  });

  it('respects concurrency cap；完成一个后补位', async () => {
    const q = new RunQueue(2);
    const d = deferredHandler();
    q.start(d.handler);
    q.enqueue({ id: '1', payload: 1, enqueuedAt: 0 });
    q.enqueue({ id: '2', payload: 1, enqueuedAt: 0 });
    q.enqueue({ id: '3', payload: 1, enqueuedAt: 0 });
    expect(d.started).toEqual(['1', '2']);         // 第 3 个被挡住
    expect(q.stats()).toEqual({ pending: 1, running: 2, concurrency: 2 });
    await d.finish('1');
    expect(d.started).toEqual(['1', '2', '3']);    // 释放一个位置后可继续
  });

  it('运行中新入队的 item 会被立刻 picked up', async () => {
    const q = new RunQueue(3);
    const seen: number[] = [];
    q.start(async (item) => { seen.push(item.payload); });
    for (let i = 0; i < 5; i++) q.enqueue({ id: String(i), payload: i, enqueuedAt: 0 });
    await flush();
    expect(seen.sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it('handler errors do not block queue', async () => {
    const q = new RunQueue(1);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen: string[] = [];
    q.start(async (item) => { seen.push(item.id); if (item.payload === 'err') throw new Error('boom'); });
    q.enqueue({ id: 'err', payload: 'err', enqueuedAt: 0 });
    q.enqueue({ id: 'ok', payload: 'ok', enqueuedAt: 0 });
    await flush(); await flush();
    err.mockRestore();
    expect(seen).toEqual(['err', 'ok']);
    expect(q.stats().running).toBe(0);
  });

  it('同一 id 在 pending 中只保留一条（dedupe）', () => {
    const q = new RunQueue(1);
    expect(q.enqueue({ id: 'x', payload: 1, enqueuedAt: 0 })).toBe(true);
    expect(q.enqueue({ id: 'x', payload: 1, enqueuedAt: 0 })).toBe(false);
    expect(q.has('x')).toBe(true);
    expect(q.peek().map((p) => p.id)).toEqual(['x']);
  });
});

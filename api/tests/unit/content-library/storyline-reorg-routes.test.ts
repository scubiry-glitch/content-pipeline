/** ADR-006 阶段 2a：故事线重整的手动触发与日志读取接口 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';

const mocks = vi.hoisted(() => ({
  runRecordedReorg: vi.fn(),
  readReorgEvents: vi.fn(),
}));
vi.mock('../../../src/modules/content-library/storylines/reorgJob.js', () => mocks);
vi.mock('../../../src/kernel/workspace/index.js', () => ({
  withWorkspaceTx: (_ws: string, fn: (db: unknown) => unknown) => fn({ fake: true }),
}));

import { registerStorylineReorg } from '../../../src/modules/content-library/routes/storylineReorg.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
async function app(workspace: string | null = WS) {
  const a = Fastify();
  a.addHook('preHandler', async (req) => {
    (req as unknown as { auth: unknown }).auth = workspace ? { workspace: { id: workspace }, user: { id: 'u1' } } : {};
  });
  registerStorylineReorg(a);
  await a.ready();
  return a;
}

describe('POST /storylines/reorg/run', () => {
  beforeEach(() => vi.clearAllMocks());

  it('按会话工作区手动重整，返回计数与截断后的事件', async () => {
    const events = Array.from({ length: 250 }, (_, i) => ({ event: 'member_joined', id: `q${i}` }));
    mocks.runRecordedReorg.mockResolvedValue({ baseline: false, applied: true, lines: 3, members: 40, events, counts: { joined: 250 } });
    const res = await (await app()).inject({ method: 'POST', url: '/storylines/reorg/run' });
    expect(res.statusCode).toBe(200);
    expect(mocks.runRecordedReorg).toHaveBeenCalledWith(WS, 'manual');
    const body = res.json();
    expect(body).toMatchObject({ baseline: false, lines: 3, members: 40, counts: { joined: 250 }, truncated: true });
    expect(body.events).toHaveLength(200);
  });

  it('未选工作区 → 403', async () => {
    const res = await (await app(null)).inject({ method: 'POST', url: '/storylines/reorg/run' });
    expect(res.statusCode).toBe(403);
    expect(mocks.runRecordedReorg).not.toHaveBeenCalled();
  });
});

describe('GET /storylines/reorg/events', () => {
  beforeEach(() => vi.clearAllMocks());

  it('默认近 7 天、最多 500 条', async () => {
    mocks.readReorgEvents.mockResolvedValue([{ id: '1' }]);
    const res = await (await app()).inject({ method: 'GET', url: '/storylines/reorg/events' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ events: [{ id: '1' }] });
    expect(mocks.readReorgEvents).toHaveBeenCalledWith({ fake: true }, WS, { days: 7, limit: 500 });
  });

  it('参数越界 → 400', async () => {
    const res = await (await app()).inject({ method: 'GET', url: '/storylines/reorg/events?days=0' });
    expect(res.statusCode).toBe(400);
  });
});

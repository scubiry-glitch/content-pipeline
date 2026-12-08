import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { createRouter } from '../../../src/modules/meeting-notes/router.js';
import { RunEngine } from '../../../src/modules/meeting-notes/runs/runEngine.js';

const runId = '11111111-1111-1111-1111-111111111111';
const url = `/mn/runs/${runId}/staged-report`;
const headers = { 'x-api-key': 'dev-api-key-change-in-production' };

describe('GET /runs/:id/staged-report', () => {
  let app: ReturnType<typeof Fastify>;
  const query = vi.fn();

  async function register(rows: Record<string, unknown>[]) {
    app = Fastify({ logger: false });
    query.mockResolvedValue({ rows });
    const deps = { db: { query } };
    await app.register(createRouter({
      deps,
      getRun: (id: string) => RunEngine.prototype.get.call({ deps }, id),
    } as unknown as MeetingNotesEngine), { prefix: '/mn' });
  }

  afterEach(async () => {
    await app.close();
    query.mockReset();
  });

  it('返回运行状态、时间和阶段统计', async () => {
    const staged = { stage0: { turnCount: 12, segmentCount: 3 } };
    const startedAt = '2026-05-01T00:00:00.000Z';
    await register([{
      id: runId, state: 'running', started_at: startedAt, finished_at: null,
      metadata: { mode: 'staged', staged },
    }]);
    const res = await app.inject({ url, headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ runId, mode: 'staged', status: 'running', startedAt, finishedAt: null, staged });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FROM mn_runs'), [runId]);
  });

  it('展示该次运行的产出质检回执', async () => {
    const qualityGate = { runId, version: 'staged-quality@v1', level: 'review', checks: { title: { state: 'needs_review' } } };
    await register([{ id: runId, state: 'running', metadata: { mode: 'staged', qualityGate } }]);
    const res = await app.inject({ url, headers });
    expect(res.statusCode).toBe(200);
    expect(res.json().qualityGate).toEqual(qualityGate);
  });

  it('兼容没有 staged 元数据的旧运行', async () => {
    await register([{ id: runId, state: 'succeeded' }]);
    const res = await app.inject({ url, headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      runId, mode: 'multi-axis', status: 'succeeded', startedAt: null, finishedAt: null, staged: null,
    });
  });

  it('返回 404，并在查询前拒绝非法 ID 和未认证请求', async () => {
    await register([]);
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect((await app.inject({ url: '/mn/runs/invalid/staged-report', headers })).statusCode).toBe(404);
    expect(query).not.toHaveBeenCalled();
    expect((await app.inject({ url, headers })).statusCode).toBe(404);
  });
});

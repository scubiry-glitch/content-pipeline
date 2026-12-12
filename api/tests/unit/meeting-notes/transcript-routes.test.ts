/** P6.17：「核 · 原文」逐字原文接口，编号与议题 #T 锚点同为 Stage 0 turn */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';

vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: async () => undefined }));

import { registerTranscriptRoutes } from '../../../src/modules/meeting-notes/routes/transcript.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const MID = '76b75639-a1af-4de2-a9e3-c6424b8b14f3';
const query = vi.fn();

async function app(auth: object = { via: 'session', workspace: { id: WS } }) {
  const a = Fastify();
  a.addHook('onRequest', async (req) => { (req as unknown as { auth: object }).auth = auth; });
  registerTranscriptRoutes(a, { engine: { deps: { db: { query } } } } as never);
  await a.ready();
  return a;
}

describe('会议逐字原文接口', () => {
  beforeEach(() => query.mockReset());

  it('按 Stage 0 编号返回发言，并带说话人标签', async () => {
    query.mockResolvedValue({ rows: [{ content: '说话人1：先看代发数据。\n说话人2：有效户229万。\n说话人1：好的。' }] });
    const res = await (await app()).inject({ method: 'GET', url: `/meetings/${MID}/transcript` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.turns.length).toBeGreaterThan(0);
    expect(body.turns[0].turn).toBe(1);
    expect(body.turns.map((t: { text: string }) => t.text).join('')).toContain('有效户229万');
    expect(body.turns.some((t: { speaker: string | null }) => t.speaker === '说话人2')).toBe(true);
    // 查询按当前工作区过滤
    expect(query.mock.calls[0][1]).toEqual([MID, WS]);
    expect(String(query.mock.calls[0][0])).toContain('workspace_id');
  });

  it('会议不存在或不在本工作区时 404，非法 id 400', async () => {
    query.mockResolvedValue({ rows: [] });
    const a = await app();
    expect((await a.inject({ method: 'GET', url: `/meetings/${MID}/transcript` })).statusCode).toBe(404);
    expect((await a.inject({ method: 'GET', url: '/meetings/not-a-uuid/transcript' })).statusCode).toBe(400);
  });

  it('API key（无工作区）不返回原文', async () => {
    const res = await (await app({ via: 'api-key' })).inject({ method: 'GET', url: `/meetings/${MID}/transcript` });
    expect(res.statusCode).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
});

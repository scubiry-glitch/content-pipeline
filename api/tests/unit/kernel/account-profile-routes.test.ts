/** PATCH /api/v1/account/profile — 当前登录账号的昵称（users.name） */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: async () => {} }));
import { registerAccountRoutes } from '../../../src/kernel/account/profile.js';

const USER = '0f1c7d1e-6a2b-4c1e-9d2a-9f1d4a2b3c4d';
async function app(auth: Record<string, unknown>) {
  const a = Fastify();
  a.addHook('preHandler', async (req) => { (req as unknown as { auth: unknown }).auth = auth; });
  // 和 server.ts 一样经 fastify.register 挂载，确保插件在 ready() 内正常启动（同步 2 参函数会被 avvio 当成回调式）
  a.register(registerAccountRoutes, { db: { query: mocks.query } });
  await a.ready();
  return a;
}
const session = { via: 'session', user: { id: USER, email: 'me@example.com', name: 'Admin' }, workspace: { id: 'w' } };

describe('PATCH /profile', () => {
  beforeEach(() => vi.clearAllMocks());

  it('改昵称：去首尾空白后写入 users.name，返回新名字与 ViewMeta', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: USER, name: '老张', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-21T00:00:00Z' }] });
    const res = await (await app(session)).inject({ method: 'PATCH', url: '/profile', payload: { name: '  老张 ' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: { id: USER, name: '老张' } });
    expect(res.json().meta).toBeTruthy();
    expect(res.headers['cache-control']).toBe('no-store');
    const [sql, params] = mocks.query.mock.calls[0];
    expect(sql).toMatch(/UPDATE users SET name=\$2, updated_at=NOW\(\) WHERE id=\$1/);
    expect(params).toEqual([USER, '老张']);
  });

  it('昵称为空、过长或带未知字段时返回 400', async () => {
    for (const payload of [{ name: '   ' }, { name: 'x'.repeat(41) }, { name: 'ok', admin: true }]) {
      const res = await (await app(session)).inject({ method: 'PATCH', url: '/profile', payload });
      expect(res.statusCode).toBe(400);
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('API Key 没有账号资料，拒绝修改', async () => {
    const res = await (await app({ via: 'api-key', user: { id: 'api-key', name: 'API Key' } })).inject({ method: 'PATCH', url: '/profile', payload: { name: 'x' } });
    expect(res.statusCode).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});

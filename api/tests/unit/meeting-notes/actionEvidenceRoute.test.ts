import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { registerActionEvidence } from '../../../src/modules/meeting-notes/routes/actionEvidence.js';
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: vi.fn(async () => {}) }));
const id = '4d7e0637-31fb-4214-83c8-01d0551ca176';
const path = '/commitments/' + id + '/evidence';
function setup(actor = 'user') {
  const app = Fastify();
  app.addHook('onRequest', async (req) => {
    (req as any).auth = { via: 'session', user: { id: actor }, workspace: { id } };
  });
  let content = '小李：你把图发给我。\n小周：好，我今天发。';
  const query = vi.fn(async (sql: string, params?: any[]) => {
    if (sql.includes('kernel_egress_audit')) return { rows: [{ id: 'audit' }] };
    expect(params?.slice(0, 2)).toEqual([id, id]);
    return {
      rows: content
        ? [{ mid: id, content, anchors: [1], refs: [{ turn: 1, quote: '你把图发给我' }], source: 'staged' }]
        : [],
    };
  });
  const completeWithSystem = vi.fn(async () =>
    JSON.stringify({ state: 'assigned', source: { turn: 1, quote: '你把图发给我' } }),
  );
  registerActionEvidence(app, { db: { query }, llm: { completeWithSystem } });
  return {
    app,
    query,
    completeWithSystem,
    replace: (s: string) => {
      content = s;
    },
  };
}
it('拒绝无用户、越权、未确认、未知字段和过期预览', async () => {
  expect((await setup('api-key').app.inject(path)).statusCode).toBe(403);
  const { app, replace, completeWithSystem } = setup();
  const res = await app.inject(path);
  expect(res.headers['cache-control']).toBe('no-store');
  const { sourceVersion } = res.json().data;
  expect(completeWithSystem).not.toHaveBeenCalled();
  const post = (payload: object) => app.inject({ method: 'POST', url: path, payload });
  expect((await post({ sourceVersion })).statusCode).toBe(400);
  expect((await post({ sourceVersion, confirmed: true, lines: [] })).statusCode).toBe(400);
  replace('小李：你把图发给我。新内容。');
  expect((await post({ sourceVersion, confirmed: true })).statusCode).toBe(409);
  replace('');
  expect((await post({ sourceVersion, confirmed: true })).statusCode).toBe(404);
  expect(completeWithSystem).not.toHaveBeenCalled();
});
it('每次调用有独立门禁，第二轮前失权不再发送', async () => {
  const { app, query, completeWithSystem, replace } = setup();
  const { sourceVersion } = (await app.inject(path)).json().data;
  completeWithSystem.mockImplementationOnce(async () => {
    replace('');
    return JSON.stringify({ state: 'assigned', source: { turn: 1, quote: '你把图发给我' } });
  });
  const res = await app.inject({ method: 'POST', url: path, payload: { sourceVersion, confirmed: true } });
  expect(res.statusCode).toBe(404);
  expect(completeWithSystem).toHaveBeenCalledTimes(1);
  expect(query.mock.calls.filter(([sql]) => sql.includes('kernel_egress_audit'))).toHaveLength(1);
});
it('审计没有回执则不发送；模型异常不返回原始错误', async () => {
  const { app, query, completeWithSystem } = setup();
  const { sourceVersion } = (await app.inject(path)).json().data;
  const post = () => app.inject({ method: 'POST', url: path, payload: { sourceVersion, confirmed: true } });
  const impl = query.getMockImplementation()!;
  query.mockImplementation(async (sql, params) =>
    sql.includes('kernel_egress_audit') ? { rows: [] } : impl(sql, params),
  );
  expect((await post()).statusCode).toBe(403);
  expect(completeWithSystem).not.toHaveBeenCalled();
  query.mockImplementation(impl);
  completeWithSystem.mockRejectedValueOnce(Error('private excerpt'));
  const res = await post();
  expect(res.statusCode).toBe(502);
  expect(res.body).not.toContain('private excerpt');
});

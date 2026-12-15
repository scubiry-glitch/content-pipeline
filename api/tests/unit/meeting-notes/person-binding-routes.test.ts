/** GET/PUT /me/person — 登录账号在当前工作区花名册里绑定的人物 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';

const mocks = vi.hoisted(() => ({ query: vi.fn(), getBoundPerson: vi.fn(), setBoundPerson: vi.fn() }));
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: async () => {} }));
vi.mock('../../../src/modules/meeting-notes/review/personBindingService.js', () => ({
  getBoundPerson: mocks.getBoundPerson,
  setBoundPerson: mocks.setBoundPerson,
  PersonNotInWorkspaceError: class extends Error { code = 'PERSON_NOT_IN_WORKSPACE' },
}));
import { registerPersonBindingRoutes } from '../../../src/modules/meeting-notes/routes/personBinding.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14d';
const USER = '0f1c7d1e-6a2b-4c1e-9d2a-9f1d4a2b3c4d';
const PERSON = 'b3f0d8b6-2a6c-4c1e-9a0e-5f6d7c8b9a1e';
const bound = { personId: PERSON, canonicalName: '张三', aliases: ['老张'], createdAt: '2026-12-21T00:00:00.000Z' };

async function app(auth: Record<string, unknown>) {
  const a = Fastify();
  a.addHook('preHandler', async (req) => { (req as unknown as { auth: unknown }).auth = auth; });
  registerPersonBindingRoutes(a, { engine: { deps: { db: { query: mocks.query } } } } as never);
  await a.ready();
  return a;
}
const session = { via: 'session', user: { id: USER }, workspace: { id: WS }, workspaces: [] };

describe('GET /me/person', () => {
  beforeEach(() => vi.clearAllMocks());

  it('返回当前工作区的绑定人物，带 ViewMeta；未绑定为 data=null', async () => {
    mocks.getBoundPerson.mockResolvedValueOnce(bound);
    const res = await (await app(session)).inject({ method: 'GET', url: '/me/person' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: bound });
    expect(res.json().meta).toBeTruthy();
    expect(res.headers['cache-control']).toBe('no-store');
    expect(mocks.getBoundPerson).toHaveBeenCalledWith({ query: mocks.query }, WS, USER);

    mocks.getBoundPerson.mockResolvedValueOnce(null);
    const none = await (await app(session)).inject({ method: 'GET', url: '/me/person' });
    expect(none.json()).toMatchObject({ data: null });
  });

  it('API Key 或未选工作区时拒绝', async () => {
    const key = await (await app({ via: 'api-key', user: { id: 'api-key' }, workspace: { id: WS } })).inject({ method: 'GET', url: '/me/person' });
    expect(key.statusCode).toBe(403);
    const noWs = await (await app({ ...session, workspace: undefined })).inject({ method: 'GET', url: '/me/person' });
    expect(noWs.statusCode).toBe(403);
    expect(mocks.getBoundPerson).not.toHaveBeenCalled();
  });
});

describe('PUT /me/person', () => {
  beforeEach(() => vi.clearAllMocks());

  it('绑定本工作区的人物', async () => {
    mocks.setBoundPerson.mockResolvedValueOnce(bound);
    const res = await (await app(session)).inject({ method: 'PUT', url: '/me/person', payload: { personId: PERSON } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: bound });
    expect(mocks.setBoundPerson).toHaveBeenCalledWith({ query: mocks.query }, WS, USER, PERSON);
  });

  it('personId 为 null 时解除绑定', async () => {
    mocks.setBoundPerson.mockResolvedValueOnce(null);
    const res = await (await app(session)).inject({ method: 'PUT', url: '/me/person', payload: { personId: null } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: null });
    expect(mocks.setBoundPerson).toHaveBeenCalledWith({ query: mocks.query }, WS, USER, null);
  });

  it('人物不在本工作区返回 404；参数不合法返回 400', async () => {
    mocks.setBoundPerson.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'PERSON_NOT_IN_WORKSPACE' }));
    const missing = await (await app(session)).inject({ method: 'PUT', url: '/me/person', payload: { personId: PERSON } });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('PERSON_NOT_IN_WORKSPACE');

    const bad = await (await app(session)).inject({ method: 'PUT', url: '/me/person', payload: { personId: 'not-a-uuid' } });
    expect(bad.statusCode).toBe(400);
  });
});

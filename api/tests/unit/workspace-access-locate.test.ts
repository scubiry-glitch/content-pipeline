import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { registerWorkspaceAccessRoutes } from '../../src/kernel/workspace/accessLocate.js';
import type { RequestAuth } from '../../src/middleware/auth.js';

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';
const WS_C = '33333333-3333-4333-8333-333333333333';
const MEETING_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PERSON_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SANDBOX_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

type FakeWorkspace = { id: string; name: string; slug: string; role: 'owner' | 'admin' | 'member' };

const wsA: FakeWorkspace = { id: WS_A, name: '个人工作区', slug: 'personal', role: 'owner' };
const wsB: FakeWorkspace = { id: WS_B, name: '产品团队', slug: 'product', role: 'member' };
const wsC: FakeWorkspace = { id: WS_C, name: '投资委员会', slug: 'ic', role: 'admin' };

function makeAuth(opts: {
  via?: 'session' | 'api-key';
  current?: FakeWorkspace | null;
  workspaces?: FakeWorkspace[];
}): RequestAuth {
  if (opts.via === 'api-key') {
    return {
      user: {
        id: 'api-key',
        email: 'api-key@local',
        name: 'API Key',
        isSuperAdmin: true,
        mustChangePassword: false,
      },
      workspace: null,
      workspaces: [],
      sessionId: null,
      via: 'api-key',
      expiresAt: null,
    };
  }
  return {
    user: {
      id: 'user-1',
      email: 'alice@example.com',
      name: 'Alice',
      isSuperAdmin: false,
      mustChangePassword: false,
    },
    workspace: opts.current ?? null,
    workspaces: opts.workspaces ?? [],
    sessionId: 'sess-1',
    via: 'session',
    expiresAt: new Date(Date.now() + 86400_000),
  };
}

async function buildApp(
  auth: RequestAuth,
  dbQuery: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }>,
) {
  const app = Fastify({ logger: false });
  app.addHook('preHandler', async (request) => {
    request.auth = auth;
  });
  await app.register(registerWorkspaceAccessRoutes, {
    prefix: '/workspace-access',
    runInWorkspace: async (_wsId, fn) => fn({ query: dbQuery }),
    skipAuthHook: true,
  });
  await app.ready();
  return app;
}

describe('GET /workspace-access/locate', () => {
  it('returns 400 when kind or id is missing/invalid', async () => {
    const dbQuery = vi.fn().mockResolvedValue({ rows: [] });
    const app = await buildApp(makeAuth({ current: wsA, workspaces: [wsA, wsB] }), dbQuery);

    const r1 = await app.inject({ method: 'GET', url: '/workspace-access/locate?kind=unknown&id=123' });
    expect(r1.statusCode).toBe(400);

    const r2 = await app.inject({ method: 'GET', url: '/workspace-access/locate?kind=meeting' });
    expect(r2.statusCode).toBe(400);
    expect(dbQuery).not.toHaveBeenCalled();
  });

  it('returns switch_workspace when resource belongs to another workspace of the current user', async () => {
    const dbQuery = vi.fn().mockImplementation(async (_sql: string, params?: unknown[]) => {
      const [id, wsId] = params ?? [];
      if (id === MEETING_ID && wsId === WS_B) return { rows: [{ found: 1 }] };
      return { rows: [] };
    });
    const app = await buildApp(makeAuth({ current: wsA, workspaces: [wsA, wsB, wsC] }), dbQuery);

    const res = await app.inject({
      method: 'GET',
      url: `/workspace-access/locate?kind=meeting&id=${MEETING_ID}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('switch_workspace');
    expect(body.currentWorkspace).toEqual(wsA);
    expect(body.targetWorkspace).toEqual(wsB);
    expect(body.candidateWorkspaces).toEqual([wsB]);
    expect(body.hasAnyWorkspace).toBe(true);
    expect(body.meta).toBeDefined();
  });

  it('never queries workspaces the user is not a member of and returns no_access when not found', async () => {
    const queriedWorkspaces: string[] = [];
    const dbQuery = vi.fn().mockImplementation(async (_sql: string, params?: unknown[]) => {
      queriedWorkspaces.push(String(params?.[1]));
      return { rows: [] };
    });
    const app = await buildApp(makeAuth({ current: wsA, workspaces: [wsA, wsB] }), dbQuery);

    const res = await app.inject({
      method: 'GET',
      url: `/workspace-access/locate?kind=meeting&id=${MEETING_ID}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('no_access');
    expect(body.targetWorkspace).toBeNull();
    expect(body.candidateWorkspaces).toEqual([]);
    expect(queriedWorkspaces).toEqual([WS_A, WS_B]);
    expect(queriedWorkspaces).not.toContain(WS_C);
  });

  it('returns in_current_workspace when resource actually exists in current workspace', async () => {
    const dbQuery = vi.fn().mockImplementation(async (_sql: string, params?: unknown[]) => {
      const [id, wsId] = params ?? [];
      if (id === PERSON_ID && wsId === WS_A) return { rows: [{ found: 1 }] };
      return { rows: [] };
    });
    const app = await buildApp(makeAuth({ current: wsA, workspaces: [wsA, wsB] }), dbQuery);

    const res = await app.inject({
      method: 'GET',
      url: `/workspace-access/locate?kind=person&id=${PERSON_ID}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('in_current_workspace');
    expect(body.targetWorkspace).toEqual(wsA);
    // Should short-circuit after finding in current workspace
    expect(dbQuery).toHaveBeenCalledTimes(1);
  });

  it('returns no_workspace immediately when user has joined zero workspaces', async () => {
    const dbQuery = vi.fn().mockResolvedValue({ rows: [] });
    const app = await buildApp(makeAuth({ current: null, workspaces: [] }), dbQuery);

    const res = await app.inject({
      method: 'GET',
      url: `/workspace-access/locate?kind=meeting&id=${MEETING_ID}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('no_workspace');
    expect(body.hasAnyWorkspace).toBe(false);
    expect(dbQuery).not.toHaveBeenCalled();
  });

  it('skips SQL and returns no_access for non-UUID ids on UUID-only resource kinds', async () => {
    const dbQuery = vi.fn().mockResolvedValue({ rows: [] });
    const app = await buildApp(makeAuth({ current: wsA, workspaces: [wsA, wsB] }), dbQuery);

    const res = await app.inject({
      method: 'GET',
      url: '/workspace-access/locate?kind=sandbox&id=not-a-uuid',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('no_access');
    expect(dbQuery).not.toHaveBeenCalled();
  });

  it('supports storyline fallback tables and collects multiple matching workspaces for storyline keys', async () => {
    const dbQuery = vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
      const [id, wsId] = params ?? [];
      if (id === 'agg:ai-infra' && sql.includes('content_storyline_confirmed_goals') && (wsId === WS_B || wsId === WS_C)) {
        return { rows: [{ found: 1 }] };
      }
      return { rows: [] };
    });
    const app = await buildApp(makeAuth({ current: wsA, workspaces: [wsA, wsB, wsC] }), dbQuery);

    const res = await app.inject({
      method: 'GET',
      url: '/workspace-access/locate?kind=storyline&id=agg:ai-infra',
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('switch_workspace');
    expect(body.targetWorkspace).toEqual(wsB);
    expect(body.candidateWorkspaces).toEqual([wsB, wsC]);
  });

  it('supports knowledge_node with meeting_question and expert resource kinds', async () => {
    const dbQuery = vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
      const [id, wsId] = params ?? [];
      if (sql.includes('v_question_ledger') && id === SANDBOX_ID && wsId === WS_B) {
        return { rows: [{ found: 1 }] };
      }
      if (sql.includes('expert_profiles') && id === 'exp-custom-1' && wsId === WS_C) {
        return { rows: [{ found: 1 }] };
      }
      return { rows: [] };
    });
    const app = await buildApp(makeAuth({ current: wsA, workspaces: [wsA, wsB, wsC] }), dbQuery);

    const r1 = await app.inject({
      method: 'GET',
      url: `/workspace-access/locate?kind=knowledge_node&sourceKind=meeting_question&id=${SANDBOX_ID}`,
    });
    expect(r1.statusCode).toBe(200);
    expect(r1.json().status).toBe('switch_workspace');
    expect(r1.json().targetWorkspace).toEqual(wsB);

    const r2 = await app.inject({
      method: 'GET',
      url: '/workspace-access/locate?kind=expert&id=exp-custom-1',
    });
    expect(r2.statusCode).toBe(200);
    expect(r2.json().status).toBe('switch_workspace');
    expect(r2.json().targetWorkspace).toEqual(wsC);
  });

  it('returns no_access for api-key auth without querying workspace tables', async () => {
    const dbQuery = vi.fn().mockResolvedValue({ rows: [] });
    const app = await buildApp(makeAuth({ via: 'api-key' }), dbQuery);

    const res = await app.inject({
      method: 'GET',
      url: `/workspace-access/locate?kind=meeting&id=${MEETING_ID}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('no_access');
    expect(dbQuery).not.toHaveBeenCalled();
  });
});

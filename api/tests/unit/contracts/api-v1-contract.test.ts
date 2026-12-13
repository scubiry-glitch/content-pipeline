/**
 * ADR-006 P1.7 · /api/v1 稳定契约快照 + Bearer Token 跨域认证 + CORS 白名单测试
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';

const { resolveSessionMock } = vi.hoisted(() => ({
  resolveSessionMock: vi.fn(),
}));

vi.mock('../../../src/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'cp_session',
  resolveSession: resolveSessionMock,
}));

import { createV1Routes } from '../../../src/routes/v1/index.js';
import { V1_OPENAPI_SPEC } from '../../../src/routes/v1/schema.js';
import { buildCorsOptions } from '../../../src/middleware/corsConfig.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SCOPE = 'e4e4e4e4-e4e4-e4e4-e4e4-e4e4e4e4e4e4';
const ALLOWED_ORIGIN = 'https://private-client.example.com';
const BLOCKED_ORIGIN = 'https://evil.example.com';

async function buildTestApp(dbQuery: ReturnType<typeof vi.fn>) {
  const app = Fastify();
  await app.register(cors, buildCorsOptions(`${ALLOWED_ORIGIN},http://localhost:5173`));
  await app.register(cookie);
  await app.register(createV1Routes({ dbQuery }), { prefix: '/api/v1' });
  return app;
}

beforeEach(() => {
  resolveSessionMock.mockReset();
  resolveSessionMock.mockImplementation(async (token: string) => {
    if (token !== 'valid-bearer-session') return null;
    return {
      sessionId: 'sess-1',
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: 'u1', email: 'ceo@example.com', name: 'CEO', isSuperAdmin: false, mustChangePassword: false },
      currentWorkspace: { id: WS, name: 'Default', slug: 'default', role: 'owner' },
      workspaces: [{ id: WS, name: 'Default', slug: 'default', role: 'owner' }],
    };
  });
});

describe('P1.7 · OpenAPI v1 契约快照锁定', () => {
  it('V1_OPENAPI_SPEC 路径、安全方案与核心 Schema 保持稳定', () => {
    expect({
      openapi: V1_OPENAPI_SPEC.openapi,
      version: V1_OPENAPI_SPEC.info.version,
      securitySchemes: Object.keys(V1_OPENAPI_SPEC.components.securitySchemes),
      schemas: Object.keys(V1_OPENAPI_SPEC.components.schemas),
      paths: Object.keys(V1_OPENAPI_SPEC.paths),
      viewMetaRequired: V1_OPENAPI_SPEC.components.schemas.ViewMeta.required,
      ledgerKinds: V1_OPENAPI_SPEC.paths['/api/v1/ledger/{kind}'].get.parameters[0].schema.enum,
      ceoRooms: V1_OPENAPI_SPEC.paths['/api/v1/ceo/rooms/{room}/summary'].get.parameters[0].schema.enum,
    }).toMatchInlineSnapshot(`
      {
        "ceoRooms": [
          "compass",
          "boardroom",
          "tower",
          "war-room",
          "situation",
          "balcony",
          "panorama",
        ],
        "ledgerKinds": [
          "commitments",
          "decisions",
          "assumptions",
          "questions",
          "risks",
          "judgments",
        ],
        "openapi": "3.1.0",
        "paths": [
          "/api/v1/meetings",
          "/api/v1/meetings/{id}",
          "/api/v1/meetings/{id}/topics",
          "/api/v1/scopes/{id}/topics",
          "/api/v1/people",
          "/api/v1/people/{id}/dossier",
          "/api/v1/ledger/{kind}",
          "/api/v1/ceo/rooms/{room}/summary",
          "/api/v1/ceo/planning",
          "/api/v1/ceo/planning/goal-board",
          "/api/v1/ceo/planning/daily-focus/v2",
          "/api/v1/ceo/planning/push/settings",
          "/api/v1/ceo/planning/push/now",
          "/api/v1/ceo/okr/coverage",
          "/api/v1/ceo/okr/config",
          "/api/v1/ceo/okr/krs/{id}/preferred-line",
          "/api/v1/ceo/planning/daily-focus",
          "/api/v1/commitments/{id}/status",
          "/api/v1/ceo/planning/commitments/triage",
          "/api/v1/ceo/planning/items/{key}",
          "/api/v1/ceo/planning/export",
          "/api/v1/ceo/planning/push/feishu",
          "/api/v1/knowledge/overview",
          "/api/v1/knowledge/overview/qc",
          "/api/v1/knowledge/graph",
          "/api/v1/knowledge/storylines",
          "/api/v1/knowledge/storylines/{id}",
          "/api/v1/knowledge/pivot",
          "/api/v1/knowledge/timeline",
          "/api/v1/knowledge/nodes",
          "/api/v1/knowledge/nodes/{id}",
          "/api/v1/knowledge/subjects/{id}/name",
          "/api/v1/knowledge/subjects/{id}/domain",
          "/api/v1/knowledge/storylines/{id}/subject",
          "/api/v1/knowledge/storylines/stream",
          "/api/v1/knowledge/storylines/{id}/detail",
          "/api/v1/knowledge/storylines/{id}/summary",
          "/api/v1/knowledge/storylines/{id}/goal",
          "/api/v1/knowledge/storylines/{id}/members",
          "/api/v1/knowledge/timeline/axis",
          "/api/v1/knowledge/timeline/chains",
          "/api/v1/knowledge/timeline/rules",
          "/api/v1/knowledge/timeline/rules/{id}",
          "/api/v1/knowledge/documents",
          "/api/v1/knowledge/nodes/{id}/evidence",
          "/api/v1/knowledge/documents/{id}/pin",
          "/api/v1/knowledge/concepts",
          "/api/v1/knowledge/concepts/{id}",
          "/api/v1/knowledge/concepts/{id}/mounts",
          "/api/v1/knowledge/runs",
        ],
        "schemas": [
          "ViewMeta",
          "MeetingSummary",
          "ErrorEnvelope",
        ],
        "securitySchemes": [
          "bearerAuth",
          "cookieAuth",
          "apiKeyAuth",
        ],
        "version": "1.0.0",
        "viewMetaRequired": [
          "source",
          "freshness",
          "display_state",
        ],
      }
    `);
  });
});

describe('P1.7 · 跨域 CORS 白名单 + Bearer Token 认证 + 主链路端点', () => {
  it('CORS 白名单放行允许域、拒绝未登记域；未认证返回 401', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const app = await buildTestApp(dbQuery);

    const unauth = await app.inject({
      method: 'GET',
      url: '/api/v1/meetings',
      headers: { origin: ALLOWED_ORIGIN },
    });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);

    const blocked = await app.inject({
      method: 'GET',
      url: '/api/v1/meetings',
      headers: { origin: BLOCKED_ORIGIN, authorization: 'Bearer valid-bearer-session' },
    });
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
    await app.close();
  });

  it('模拟跨域私有前端（VITE_API_BASE + Authorization: Bearer）跑通会议列表/详情、账本与 CEO 房间摘要', async () => {
    const calls: Array<{ sql: string; params: any[] }> = [];
    const dbQuery = vi.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (/COUNT\(\*\)::int AS total FROM v_mn_meeting/.test(sql)) return { rows: [{ total: 1 }] };
      if (/FROM v_mn_meeting/.test(sql)) {
        return {
          rows: [
            {
              id: 'm-1',
              title: '华东策略周会',
              meeting_date: '2026-12-07',
              source: 'staged',
              created_at: '2026-12-07T08:00:00Z',
              updated_at: '2026-12-07T09:00:00Z',
            },
          ],
        };
      }
      if (/FROM v_commitment_ledger/.test(sql)) {
        return {
          rows: [
            {
              id: 'c-1',
              text: '下周提交测算',
              source: 'staged',
              display_state: 'ok',
              proposed_relation_count: 1,
              updated_at: '2026-12-07T09:10:00Z',
            },
          ],
        };
      }
      if (/FROM v_decision_lineage/.test(sql)) {
        return {
          rows: [
            {
              id: 'd-1',
              title: '暂缓扩张',
              source: 'staged',
              display_state: 'ok',
              proposed_relation_count: 0,
              updated_at: '2026-12-07T09:15:00Z',
            },
          ],
        };
      }
      if (/FROM ceo_l4_dirty/.test(sql)) {
        return {
          rows: [{ scope_id: SCOPE, axis: 'compass-stars', room: 'compass', basis_changed: true }],
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const app = await buildTestApp(dbQuery);
    const headers = {
      origin: ALLOWED_ORIGIN,
      authorization: 'Bearer valid-bearer-session',
    };

    // 1. 会议列表
    const rList = await app.inject({ method: 'GET', url: '/api/v1/meetings?limit=10', headers });
    expect(rList.statusCode).toBe(200);
    expect(rList.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
    const listBody = rList.json();
    expect(listBody.total).toBe(1);
    expect(listBody.items[0].id).toBe('m-1');
    expect(listBody.meta.display_state).toBe('ok');

    // 2. 会议详情
    const rDetail = await app.inject({ method: 'GET', url: '/api/v1/meetings/m-1', headers });
    expect(rDetail.statusCode).toBe(200);
    expect(rDetail.json().meeting.title).toBe('华东策略周会');
    expect(rDetail.json().meta.source).toBe('staged');

    // 3. L3 账本
    const rLedger = await app.inject({
      method: 'GET',
      url: `/api/v1/ledger/commitments?scopeId=${SCOPE}`,
      headers,
    });
    expect(rLedger.statusCode).toBe(200);
    const ledgerBody = rLedger.json();
    expect(ledgerBody.kind).toBe('commitments');
    expect(ledgerBody.items).toHaveLength(1);
    expect(ledgerBody.meta.proposed_relation_count).toBe(1);

    // 4. CEO 房间摘要
    const rRoom = await app.inject({
      method: 'GET',
      url: `/api/v1/ceo/rooms/compass/summary?scopeId=${SCOPE}`,
      headers,
    });
    expect(rRoom.statusCode).toBe(200);
    const roomBody = rRoom.json();
    expect(roomBody.room).toBe('compass');
    expect(roomBody.dirty).toHaveLength(1);
    expect(roomBody.dirty[0].basis_changed).toBe(true);
    expect(roomBody.meta.display_state).toBe('ok');

    // 规则 9 验证：所有查询都显式带上了 workspaceId
    expect(calls.every((c) => c.params.includes(WS))).toBe(true);
    await app.close();
  });
});

describe('承诺状态人工更新 · PATCH /api/v1/commitments/:id/status', () => {
  const headers = { origin: ALLOWED_ORIGIN, authorization: 'Bearer valid-bearer-session', 'content-type': 'application/json' };
  const CMT = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1';

  it('非法状态 400；承诺不存在 404；未认证 401', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [] }));
    const app = await buildTestApp(dbQuery);
    const bad = await app.inject({ method: 'PATCH', url: `/api/v1/commitments/${CMT}/status`, headers, payload: { status: 'bogus' } });
    expect(bad.statusCode).toBe(400);
    const missing = await app.inject({ method: 'PATCH', url: `/api/v1/commitments/${CMT}/status`, headers, payload: { status: 'done' } });
    expect(missing.statusCode).toBe(404);
    const unauth = await app.inject({ method: 'PATCH', url: `/api/v1/commitments/${CMT}/status`, headers: { origin: ALLOWED_ORIGIN }, payload: { status: 'done' } });
    expect(unauth.statusCode).toBe(401);
  });
});

describe('工作台按打开页面时的工作区核对规划会话', () => {
  it.each(['GET', 'PUT'] as const)('%s 会话已切区时拒绝访问规划，不读写数据库', async method => {
    const query = vi.fn(async () => ({ rows: [] }));
    const app = await buildTestApp(query);
    try {
      const path = '/api/v1/ceo/planning' + (method === 'PUT' ? '/items/manual%3A' + SCOPE : '');
      const response = await app.inject({
        method, url: path + '?expectedWorkspaceId=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        headers: { authorization: 'Bearer valid-bearer-session' },
        ...(method === 'PUT' ? { payload: { state: 'planned', title: '本周的事' } } : {}),
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().message).toContain('工作区已切换');
      expect(query).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('未切换工作区或未传校验参数时，保留原有的表单校验', async () => {
    const app = await buildTestApp(vi.fn());
    try {
      for (const suffix of ['', '?expectedWorkspaceId=' + WS]) {
        const res = await app.inject({
          method: 'PUT', url: '/api/v1/ceo/planning/items/manual%3A' + SCOPE + suffix,
          headers: { authorization: 'Bearer valid-bearer-session' }, payload: { state: 'unknown' },
        });
        expect(res.statusCode).toBe(400);
      }
    } finally { await app.close(); }
  });
});

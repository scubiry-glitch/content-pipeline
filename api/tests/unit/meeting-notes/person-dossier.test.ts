/**
 * ADR-006 P2.4 · 人物单页（Person Dossier）后端聚合与 HTTP 契约单测（零 LLM）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

const { resolveSessionMock } = vi.hoisted(() => ({
  resolveSessionMock: vi.fn(),
}));

vi.mock('../../../src/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'cp_session',
  resolveSession: resolveSessionMock,
}));

import { createV1Routes } from '../../../src/routes/v1/index.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const P1 = '33333333-3333-4333-8333-333333333333';
const M1 = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-12-07T06:00:00.000Z';

describe('P2.4 · GET /api/v1/people/:id/dossier', () => {
  beforeEach(() => {
    resolveSessionMock.mockReset();
    resolveSessionMock.mockResolvedValue({
      sessionId: 's1',
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: 'u1', email: 'ceo@example.com', name: 'CEO', isSuperAdmin: false, mustChangePassword: false },
      currentWorkspace: { id: WS, name: 'Default', slug: 'default', role: 'owner' },
      workspaces: [{ id: WS, name: 'Default', slug: 'default', role: 'owner' }],
    });
  });

  it('非 UUID 或不存在人物返回 404', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const app = Fastify();
    await app.register(cookie);
    await app.register(createV1Routes({ dbQuery }), { prefix: '/api/v1' });

    const bad = await app.inject({
      method: 'GET',
      url: '/api/v1/people/not-a-uuid/dossier',
      headers: { authorization: 'Bearer tok' },
    });
    expect(bad.statusCode).toBe(404);

    const missing = await app.inject({
      method: 'GET',
      url: `/api/v1/people/${P1}/dossier`,
      headers: { authorization: 'Bearer tok' },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('聚合人物信用分、关切议题、立场演变、承诺账本与会议记录，并附带 ViewMeta', async () => {
    const dbQuery = vi.fn(async (sql: string) => {
      if (sql.includes('FROM mn_people')) {
        return {
          rows: [{ id: P1, canonical_name: '林远', aliases: ['Lin', '林总'], role: '管理合伙人', org: '远翎资本' }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM v_person_reliability')) {
        return {
          rows: [{
            commit_total: 4, commit_done: 3, commit_slipped: 1,
            commit_kept_rate: 0.75, assumption_hit_rate: 0.8, counterfactual_accuracy: 0.67,
            sample_n: 8, display_state: 'ok', proposed_relation_count: 1,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM v_commitment_ledger')) {
        return {
          rows: [
            { id: 'c1', text: '与 LP 沟通上限', state: 'done', progress: 1, due_at: NOW, overdue_days: null, meeting_id: M1, meeting_title: 'Q2 投决会', meeting_date: NOW, source: 'staged', updated_at: NOW, display_state: 'ok', proposed_relation_count: 0 },
            { id: 'c2', text: '提交算力清单', state: 'slipped', progress: 0.3, due_at: NOW, overdue_days: 5, meeting_id: M1, meeting_title: 'Q2 投决会', meeting_date: NOW, source: 'staged', updated_at: NOW, display_state: 'ok', proposed_relation_count: 1 },
          ],
          rowCount: 2,
        };
      }
      if (sql.includes('FROM v_decision_lineage')) {
        return {
          rows: [{ id: 'd1', title: '锁定 6000 万上限', rationale: '风控优先', is_current: true, needs_review: false, meeting_id: M1, meeting_title: 'Q2 投决会', source: 'staged', created_at: NOW, updated_at: NOW, display_state: 'ok', proposed_relation_count: 0 }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM mn_belief_drift_series')) {
        return {
          rows: [{ id: 'b1', topic_id: '单笔投资上限', points: [{ meeting: M1, date: '2026-04-11', value: '$60M', confidence: 0.8 }] }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM mn_role_trajectory_points')) {
        return { rows: [{ role_label: '提出者', cnt: 3 }, { role_label: '决策者', cnt: 2 }], rowCount: 2 };
      }
      if (sql.includes('FROM mn_silence_signals')) {
        return { rows: [{ id: 's1', topic_id: '合规边界', anomaly_score: 0.82, meeting_id: M1, meeting_title: 'Q2 投决会' }], rowCount: 1 };
      }
      if (sql.includes('JOIN v_mn_meeting m ON m.id::text = mp.mid')) {
        return { rows: [{ id: M1, title: 'Q2 投决会', meeting_date: NOW, role: '提出者' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const app = Fastify();
    await app.register(cookie);
    await app.register(createV1Routes({ dbQuery }), { prefix: '/api/v1' });

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/people/${P1}/dossier?days=30`,
      headers: { authorization: 'Bearer tok' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.person.name).toBe('林远');
    expect(body.reliability.commitKeptRate).toBe(0.75);
    expect(body.reliability.sampleN).toBe(8);
    expect(body.commitments.summary).toMatchObject({ total: 2, done: 1, slipped: 1 });
    expect(body.stanceEvolution.length).toBe(1);
    expect(body.topics.some((t: any) => t.topic === '单笔投资上限')).toBe(true);
    expect(body.roleDistribution[0]).toEqual({ role: '提出者', count: 3 });
    expect(body.silences.length).toBe(1);
    expect(body.meetings.length).toBe(1);
    expect(body.meta.display_state).toBe('ok');
    expect(body.meta.source).toBe('staged');
  });
});

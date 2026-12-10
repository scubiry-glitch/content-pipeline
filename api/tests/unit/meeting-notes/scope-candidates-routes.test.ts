/** ADR-006 阶段 2b：分组候选的手动刷新接口（会议库「新分组候选」用） */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';

const candidates = vi.hoisted(() => ({ refreshCandidates: vi.fn() }));
vi.mock('../../../src/modules/meeting-notes/scope/candidates.js', () => ({
  refreshCandidates: candidates.refreshCandidates,
  listCandidates: vi.fn(),
  decideCandidate: vi.fn(),
  verdict: { parse: (x: unknown) => x },
}));
vi.mock('../../../src/modules/meeting-notes/scope/suggestRepository.js', () => {
  class SuggestionError extends Error {
    constructor(public code: string, message: string) { super(message); }
  }
  return {
    SuggestionError,
    listScopeSuggestions: vi.fn(), scopeSuggestionStats: vi.fn(),
    acceptScopeSuggestion: vi.fn(), rejectScopeSuggestion: vi.fn(),
    pendingChoices: vi.fn(), replacementScopes: vi.fn(), replaceScopeSuggestion: vi.fn(), decideSuggestionBatch: vi.fn(),
  };
});
vi.mock('../../../src/modules/meeting-notes/scope/suggestTriggers.js', () => ({ refreshWorkspaceSuggestions: vi.fn() }));
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: async () => undefined }));

import { registerScopesRoutes } from '../../../src/modules/meeting-notes/routes/scopes.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const deps = { db: { query: vi.fn() }, scopes: {} };

async function app(auth: object = { via: 'session', workspace: { id: WS }, user: { id: '99999999-9999-4999-8999-999999999999' } }) {
  const a = Fastify();
  a.addHook('onRequest', async (req) => { (req as unknown as { auth: object }).auth = auth; });
  registerScopesRoutes(a, { engine: { deps } } as never);
  await a.ready();
  return a;
}

describe('分组候选手动刷新接口', () => {
  beforeEach(() => vi.clearAllMocks());

  it('按当前工作区重算，返回本次抽取数与待审候选数', async () => {
    candidates.refreshCandidates.mockResolvedValue({ extracted: 3, candidates: 5 });
    const res = await (await app()).inject({ method: 'POST', url: '/scope-candidates/refresh', payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ extracted: 3, candidates: 5 });
    expect(candidates.refreshCandidates).toHaveBeenCalledWith(WS, deps);
  });

  it('模型中途失败也返回 200，带 error 说明已抽取的部分仍然有效', async () => {
    candidates.refreshCandidates.mockResolvedValue({ extracted: 1, candidates: 2, error: 'LLM 超时' });
    const res = await (await app()).inject({ method: 'POST', url: '/scope-candidates/refresh' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ extracted: 1, candidates: 2, error: 'LLM 超时' });
  });

  it('没有选工作区（api-key 全局视图）→ 403，不重算', async () => {
    const res = await (await app({ via: 'api-key' })).inject({ method: 'POST', url: '/scope-candidates/refresh' });
    expect(res.statusCode).toBe(403);
    expect(candidates.refreshCandidates).not.toHaveBeenCalled();
  });
});

/** ADR-006 阶段 2b：分组建议的接口（会议库「待确认建议」用） */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';

const repo = vi.hoisted(() => {
  class SuggestionError extends Error {
    constructor(public code: string, message: string) { super(message); }
  }
  return {
    SuggestionError,
    listScopeSuggestions: vi.fn(),
    scopeSuggestionStats: vi.fn(),
    acceptScopeSuggestion: vi.fn(),
    rejectScopeSuggestion: vi.fn(),
    pendingChoices: vi.fn(), replacementScopes: vi.fn(), replaceScopeSuggestion: vi.fn(), decideSuggestionBatch: vi.fn(),
  };
});
const triggers = vi.hoisted(() => ({ refreshWorkspaceSuggestions: vi.fn(), enqueueScopeFeedback: vi.fn() }));
vi.mock('../../../src/modules/meeting-notes/scope/suggestRepository.js', () => repo);
vi.mock('../../../src/modules/meeting-notes/scope/suggestTriggers.js', () => triggers);
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: async () => undefined }));

import { registerScopesRoutes } from '../../../src/modules/meeting-notes/routes/scopes.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const USER = '99999999-9999-4999-8999-999999999999';
const SID = '55555555-5555-4555-8555-555555555555';
const M1 = '11111111-1111-4111-8111-111111111111';
const tx = { query: vi.fn() };
const db = { query: vi.fn(), withWorkspace: vi.fn(async (_ws, work) => work(tx)) };
const scopes = { bindMeeting: vi.fn() };

async function app(auth: object = { via: 'session', workspace: { id: WS }, user: { id: USER } }) {
  const a = Fastify();
  a.addHook('onRequest', async (req) => { (req as unknown as { auth: object }).auth = auth; });
  registerScopesRoutes(a, { engine: { deps: { db }, scopes } } as never);
  await a.ready();
  return a;
}

describe('分组建议接口', () => {
  beforeEach(() => {vi.clearAllMocks();});

  it('列表：默认待定、按当前工作区、限制条数', async () => {
    repo.listScopeSuggestions.mockResolvedValue({ meetings: 1, items: [{ id: SID }] });
    const res = await (await app()).inject({ method: 'GET', url: '/scope-suggestions?kind=client' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ meetings: 1, items: [{ id: SID }] });
    expect(repo.listScopeSuggestions).toHaveBeenCalledWith(db, WS, { state: 'pending', kind: 'client', limit: 50, offset: 0 });
  });

  it('列表参数非法 → 400', async () => {
    const res = await (await app()).inject({ method: 'GET', url: '/scope-suggestions?kind=topic' });
    expect(res.statusCode).toBe(400);
  });

  it('统计', async () => {
    repo.scopeSuggestionStats.mockResolvedValue({ project: { adoption: 0.5 } });
    const res = await (await app()).inject({ method: 'GET', url: '/scope-suggestions/stats' });
    expect(res.json()).toEqual({ project: { adoption: 0.5 } });
    expect(repo.scopeSuggestionStats).toHaveBeenCalledWith(db, WS);
  });

  it('采纳：带采纳人；返回采纳结果', async () => {
    repo.acceptScopeSuggestion.mockResolvedValue({ id: SID, state: 'accepted' });
    const res = await (await app()).inject({ method: 'POST', url: `/scope-suggestions/${SID}/accept` });
    expect(res.statusCode).toBe(200);
    expect(repo.acceptScopeSuggestion).toHaveBeenCalledWith(tx, expect.objectContaining({ bindMeeting: expect.any(Function) }), WS, SID, USER);
    expect(res.json()).toEqual({ suggestion: { id: SID, state: 'accepted' } });
    expect(triggers.enqueueScopeFeedback).toHaveBeenCalledWith(tx, WS);
    expect(tx.query).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock'), ['scope-automation:'+WS]);
    expect(tx.query.mock.invocationCallOrder[0]).toBeLessThan(repo.acceptScopeSuggestion.mock.invocationCallOrder[0]);
    expect(repo.acceptScopeSuggestion.mock.invocationCallOrder[0]).toBeLessThan(triggers.enqueueScopeFeedback.mock.invocationCallOrder[0]);
  });

  it('采纳出错按错误码映射：不存在 404、已处理 409、分组已归档 409', async () => {
    const a = await app();
    for (const [code, status] of [['NOT_FOUND', 404], ['NOT_PENDING', 409], ['SCOPE_ARCHIVED', 409]] as const) {
      repo.acceptScopeSuggestion.mockRejectedValueOnce(new repo.SuggestionError(code, 'x'));
      const res = await a.inject({ method: 'POST', url: `/scope-suggestions/${SID}/accept` });
      expect(res.statusCode).toBe(status);
      expect(res.json().code).toBe(code);
    }
  });

  it('跳过空批次，决定失败不发复核事件', async () => {
    const a = await app();
    repo.decideSuggestionBatch.mockResolvedValueOnce({ processed: 0, skipped: 1 });
    await a.inject({
      method: 'POST',
      url: '/scope-suggestions/batch',
      payload: { ids: [SID], action: 'accept' },
    });
    repo.acceptScopeSuggestion.mockRejectedValueOnce(new repo.SuggestionError('NOT_PENDING', 'x'));
    await a.inject({ method: 'POST', url: `/scope-suggestions/${SID}/accept` });
    expect(triggers.enqueueScopeFeedback).not.toHaveBeenCalled();
  });

  it('驳回', async () => {
    repo.rejectScopeSuggestion.mockResolvedValue({ id: SID, state: 'rejected' });
    const res = await (await app()).inject({ method: 'POST', url: `/scope-suggestions/${SID}/reject` });
    expect(res.json()).toEqual({ suggestion: { id: SID, state: 'rejected' } });
    expect(repo.rejectScopeSuggestion).toHaveBeenCalledWith(tx, WS, SID, USER);
    expect(triggers.enqueueScopeFeedback).toHaveBeenCalledWith(tx, WS);
  });

  it('id 不是 UUID → 400', async () => {
    const res = await (await app()).inject({ method: 'POST', url: '/scope-suggestions/abc/accept' });
    expect(res.statusCode).toBe(400);
    expect(repo.acceptScopeSuggestion).not.toHaveBeenCalled();
  });

  it('手动刷新：可只刷几场会议', async () => {
    triggers.refreshWorkspaceSuggestions.mockResolvedValue({ meetings: 1, suggested: 1, written: 2, removed: 0, rows: [{}, {}] });
    const res = await (await app()).inject({ method: 'POST', url: '/scope-suggestions/refresh', payload: { meetingIds: [M1] } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ meta: {display_state:'ok'}, meetings: 1, suggested: 1, written: 2, removed: 0 });
    expect(triggers.refreshWorkspaceSuggestions).toHaveBeenCalledWith(WS, { source: 'manual', meetingIds: [M1] });
  });

  it('跨页选择和更换下拉仅查询当前工作区', async () => {
    const a = await app();
    repo.pendingChoices.mockResolvedValue([{ id: SID }]);
    expect((await a.inject({ method: 'GET', url: '/scope-suggestions/selection' })).json().items).toHaveLength(1);
    expect(repo.pendingChoices).toHaveBeenCalledWith(db, WS);
    await a.inject({ method: 'GET', url: '/scope-suggestions/targets?kind=project' });
    expect(repo.replacementScopes).toHaveBeenCalledWith(db, WS, 'project');
    expect((await a.inject({ method: 'GET', url: '/scope-suggestions/targets?kind=topic' })).statusCode).toBe(400);
  });

  it('更换与批量决定由工作区事务处理，批量去重并检查数量', async () => {
    const a = await app();
    repo.replaceScopeSuggestion.mockResolvedValue({ scopeId: M1 });
    const replacement = await a.inject({ method: 'POST', url: `/scope-suggestions/${SID}/replace`, payload: { scopeId: M1 } });
    expect(replacement.json()).toEqual({ scopeId: M1 });
    expect(repo.replaceScopeSuggestion).toHaveBeenCalledWith(tx, expect.anything(), WS, SID, USER, M1);
    repo.decideSuggestionBatch.mockResolvedValue({ processed: 1, skipped: 0 });
    const bulk = (ids: string[]) => a.inject({ method: 'POST', url: '/scope-suggestions/batch', payload: { action: 'reject', ids } });
    expect((await bulk([SID,SID])).json()).toEqual({ processed: 1, skipped: 0 });
    expect(triggers.enqueueScopeFeedback).toHaveBeenCalledTimes(2);
    expect(repo.decideSuggestionBatch).toHaveBeenCalledWith(tx, expect.anything(), WS, [SID], 'reject', USER);
    expect((await bulk(Array(51).fill(SID))).statusCode).toBe(400);
  });

  it('没有选工作区（api-key 全局视图）→ 403，不查库', async () => {
    const res = await (await app({ via: 'api-key' })).inject({ method: 'GET', url: '/scope-suggestions' });
    expect(res.statusCode).toBe(403);
    expect(repo.listScopeSuggestions).not.toHaveBeenCalled();
  });
});

it('收件箱空集、降级、无权与读取失败使用不同契约',async()=>{
 const a=await app();
 tx.query.mockReset().mockResolvedValueOnce({rows:[]});
 const empty=await a.inject('/scope-inbox');
 expect(empty.json()).toMatchObject({data:{total:0},meta:{display_state:'empty'}});
 expect(empty.headers['cache-control']).toBe('no-store');
 tx.query.mockResolvedValueOnce({rows:[{meetingId:M1,bindings:[],events:[],decisions:[],analysis:{state:'missing',runId:null},
  choices:[{id:SID,state:'pending',kind:'project',reasons:[]}]}]});
 const partial=await a.inject('/meetings/'+M1+'/scope-review');
 expect(partial.json()).toMatchObject({meta:{display_state:'degraded',missing:['evidence']}});
 tx.query.mockRejectedValueOnce(new Error('private source'));
 const failed=await a.inject('/scope-inbox');
 expect(failed.statusCode).toBe(503);
 expect(failed.json()).toMatchObject({requestId:expect.any(String),code:'UNAVAILABLE'});
 expect(failed.body).not.toContain('private source');
 expect((await (await app({via:'api-key'})).inject('/scope-inbox')).statusCode).toBe(403);
});

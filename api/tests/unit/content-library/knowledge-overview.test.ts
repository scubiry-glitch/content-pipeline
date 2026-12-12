import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { knowledgeViewRoutes } from '../../../src/modules/content-library/routes/views.js';

const { query, aggregate, ws } = vi.hoisted(() => ({
  query: vi.fn(),
  aggregate: vi.fn(),
  ws: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
}));
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => { req.auth = { workspace: req.headers['x-no-workspace'] ? null : { id: ws } }; },
}));
vi.mock('../../../src/kernel/workspace/index.js', async importOriginal => ({
  ...(await importOriginal<object>()),
  withWorkspaceTx: async (id: string, run: (db: unknown) => unknown) => {
    expect(id).toBe(ws);
    return run({ query });
  },
}));
vi.mock('../../../src/modules/content-library/storylines/diagnosticRepository.js', () => ({
  readDiagnosedAggregation: aggregate,
}));

const app = Fastify();
const url = '/api/v1/knowledge/overview';
beforeAll(async () => { await app.register(knowledgeViewRoutes, { prefix: '/api/v1/knowledge' }); });
afterAll(() => app.close());
beforeEach(() => {
  aggregate.mockReset();
  query.mockReset().mockResolvedValue({ rows: [] });
});

function line(key: string, subjects: string[], n: number, score5: number, tier: string, flags = ['active']) {
  return {
    record: { key, label: key, subjects, members: Array(n).fill({ title: 'private evidence' }) },
    diagnosis: { key, status: flags[0], flags, signal: { tier, score5 } },
  };
}

describe('knowledge overview', () => {
  it('只返回三条未归档重点，按信号、成员数排序；全量统计主体与诊断，按来源去重复核和元数据', async () => {
    const lines = [
      line('c', ['one'], 1, 2, 'low'),
      line('b', ['one', 'two'], 1, 4, 'mid'),
      line('a', ['two'], 3, 4, 'high'),
      line('d', ['not-visible'], 1, 3, 'mid'),
      line('old', ['two'], 9, 5, 'high', ['archived']),
    ];
    const doc = { id: 'd', kind: 'document' };
    const question = { id: 'd', kind: 'meeting_question' };
    aggregate.mockResolvedValue({
      inputs: { candidates: [doc, question, { id: 's', kind: 'meeting_signal' }] },
      view: { lines: lines.map(l => l.record), review: [doc, doc, question] },
      catalog: { subjects: [{ id: 'one', name: '一' }, { id: 'two', name: '二' }] },
      diagnostics: { counts: { active: 4, archived: 1 }, lines: lines.map(l => l.diagnosis).reverse() },
    });
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [
      { ...doc, source: 'staged', updated_at: '2026-12-09' },
      { ...question, source: 'legacy', proposed_relation_count: 2, updated_at: '2026-12-10' },
    ] });
    const response = await app.inject({ url });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(aggregate).toHaveBeenCalledWith(expect.anything(), ws, null);
    expect(query.mock.calls[0][0]).toContain('REPEATABLE READ READ ONLY');
    expect(query).toHaveBeenCalledTimes(2);
    const [sql, params] = query.mock.calls[1];
    expect(sql).toContain('a.workspace_id=$1');
    expect(sql).toContain('q.workspace_id=$1');
    expect(sql).not.toMatch(/content_document_facets|domain|parties|confidentiality/);
    expect(params).toEqual([ws, ['d'], ['d']]);
    const { data, meta } = response.json();
    expect(meta).toMatchObject({ display_state: 'ok', source: 'mixed', proposed_relation_count: 2, freshness: '2026-12-10T00:00:00.000Z' });
    expect(data).toEqual({
      lineCount: 5, diagnostics: { active: 4, archived: 1 }, reviewCount: 2,
      highlights: [
        { key: 'a', label: 'a', score5: 4, subjectNames: ['二'], memberCount: 3, flags: ['active'] },
        { key: 'b', label: 'b', score5: 4, subjectNames: ['一', '二'], memberCount: 1, flags: ['active'] },
        { key: 'd', label: 'd', score5: 3, subjectNames: [], memberCount: 1, flags: ['active'] },
      ],
      subjects: [
        { id: 'two', name: '二', high: 2, mid: 1, low: 0, total: 3 },
        { id: 'one', name: '一', high: 0, mid: 1, low: 1, total: 2 },
        { id: '__none', name: '未归属主体', high: 0, mid: 1, low: 0, total: 1 },
      ],
    });
  });

  it('未归属保留最后一行，最多六行；仅有信号时元数据也不为空', async () => {
    const subjects = Array.from({ length: 7 }, (_, i) => ({ id: String(i), name: String(i) }));
    const lines = [...subjects.map(s => line(s.id, [s.id], 1, 1, 'low')), line('na', [], 1, 1, 'low')];
    aggregate.mockResolvedValue({
      inputs: { candidates: [{ id: 's', kind: 'meeting_signal' }] }, catalog: { subjects },
      view: { lines: lines.map(l => l.record), review: [] },
      diagnostics: { counts: { active: 8 }, lines: lines.map(l => l.diagnosis) },
    });
    const result = (await app.inject({ url })).json();
    expect(result.data.subjects.map((s: any) => s.id)).toEqual(['0', '1', '2', '3', '4', '__none']);
    expect(result.meta.display_state).toBe('ok');
  });

  it.each(['', '/qc'])('未选或跨工作区、未知参数被拒绝 %s', async suffix => {
    const route = url + suffix;
    expect((await app.inject({ url: route, headers: { 'x-no-workspace': 'true' } })).statusCode).toBe(403);
    expect((await app.inject({ url: route + '?workspaceId=other' })).statusCode).toBe(403);
    expect((await app.inject({ url: route + '?scopeId=' + ws })).statusCode).toBe(400);
    expect(aggregate).not.toHaveBeenCalled();
  });

  it('质检状态独立查询，跳过无分值的对照日且不读取金标或维度', async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [
      { day: '2026-12-10', status: 'ok', overall: 86, updated_at: '2026-12-10' },
      { day: '2026-12-06', status: 'warn', overall: 74, updated_at: '2026-12-06' },
    ] });
    const response = await app.inject({ url: url + '/qc' });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({
      data: { latest: { day: '2026-12-10', status: 'ok', overall: 86 }, deltaOverall: 12 },
      meta: { freshness: '2026-12-10T00:00:00.000Z', display_state: 'ok' },
    });
    expect(aggregate).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(2);
    const [sql, params] = query.mock.calls[1];
    expect(sql).toContain('workspace_id=$1');
    expect(sql).toContain('overall IS NOT NULL');
    expect(sql).toContain('LIMIT 2');
    expect(sql).not.toMatch(/dimensions|gold_standards/);
    expect(params[0]).toBe(ws);
  });

  it('最新质检无分数时不显示旧分数，旧分数不参与分差', async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [
      { day: '2026-12-10', status: 'fail', overall: null },
      { day: '2026-12-08', status: 'ok', overall: 95 },
    ] });
    expect((await app.inject({ url: url + '/qc' })).json().data).toEqual({
      latest: { day: '2026-12-10', status: 'fail', overall: null }, deltaOverall: null,
    });
    expect((await app.inject({ url: url + '/qc' })).json()).toMatchObject({
      data: { latest: null, deltaOverall: null }, meta: { display_state: 'empty' },
    });
  });
});

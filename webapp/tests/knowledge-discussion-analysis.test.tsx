import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, it, vi, expect } from 'vitest';
import { NodePage } from '../src/apps/knowledge/NodePages';
const ctx = vi.hoisted(() => ({ workspaceId: 'ws', loading: false }));
vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => ctx }));
let root: ReturnType<typeof create>;
afterEach(() => {
  if (root) act(() => root.unmount());
  vi.unstubAllGlobals();
});
it('在讨论详情查看分数、摘录、出处和相关文档；显式生成才发起预算任务，切区后清空旧结果', async () => {
  const calls: string[] = [];
  let finish = () => {};
  const render = () => (
    <MemoryRouter
      initialEntries={['/knowledge/nodes/d?kind=discussion&scopeId=s']}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <Routes>
        <Route path="/knowledge/nodes/:id" element={<NodePage />} />
      </Routes>
    </MemoryRouter>
  );
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    const u = new URL(url, 'http://local'),
      ws = u.searchParams.get('workspaceId');
    expect(u.searchParams.get('scopeId')).toBe('s');
    const method = opts.method!;
    calls.push(method + ' ' + u.pathname);
    if (u.pathname.endsWith('/evidence'))
      return new Response(
        JSON.stringify({
          data: {
            node: { id: 'd', kind: 'discussion', title: '进展', lineKeys: [] },
            summary: '',
            upstream: [],
            points: [],
            analysis: { fiveW2H: {}, consensus: [], divergence: [], tensions: [], claims: [] },
            lines: [],
            choices: [],
            editable: false,
          },
        }),
      );
    if (method === 'POST') await new Promise<void>((r) => (finish = r));
    return new Response(
      JSON.stringify({
        discussionId: 'd',
        title: '进展',
        score5: 4,
        signalTier: 'high',
        distilledSummary: method === 'POST' ? '过期模型结果' : '试点摘要' + ws,
        scoreSource: 'rule',
        source: 'deterministic_fallback',
        jobStatus: 'evidence',
        modelCalls: 0,
        decisions: ['保留抽查'],
        goals: [],
        consensusMap: { agreements: [], divergences: [] },
        refs: { summary: [1], decisions: [1], goals: [], agreements: [], divergences: [] },
        evidence: [{ id: 1, text: '保留抽查', field: '决策', location: '时间链第 1 项' }],
        relatedDocuments: [{ id: 'doc', title: '验收文档', sharedTerms: ['试点'], score: 3 }],
      }),
    );
  });
  ctx.workspaceId = 'ws';
  await act(async () => {
    root = create(render());
  });
  const by = (s: string) => root.root.findByProps({ 'aria-label': s });
  const screen = () => JSON.stringify(root.toJSON());
  await act(async () => by('查看讨论深挖').props.onClick());
  expect(screen()).toContain('试点摘要ws');
  expect(screen()).toContain('时间链第 1 项');
  expect(calls.at(-1)).toBe('GET /api/v1/content-library/discussions/d/evidence-analysis');
  expect(
    root.root
      .findAllByType('a')
      .some((a) => a.props.href.includes('/knowledge/nodes/doc?') && a.props.href.includes('scopeId=s')),
  ).toBe(true);
  act(() => {
    void by('生成深挖分析').props.onClick();
  });
  expect(calls.at(-1)).toBe('POST /api/v1/content-library/discussions/d/evidence-analysis');
  ctx.workspaceId = 'other';
  await act(async () => root.update(render()));
  await act(async () => finish());
  expect(screen()).not.toContain('过期模型结果');
  expect(screen()).not.toContain('试点摘要ws');
});

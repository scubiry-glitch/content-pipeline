import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { KnowledgeOverviewPage } from './KnowledgeOverviewPage';

let workspaceId: string | null;
vi.mock('../../shared/workspaceContext', () => ({ useWorkspaceContext: () => ({ workspaceId }) }));
let root: ReturnType<typeof create>;
const page = () => React.createElement(MemoryRouter, {
  future: { v7_startTransition: true, v7_relativeSplatPath: true },
  children: React.createElement(KnowledgeOverviewPage),
});
const text = () => JSON.stringify(root.toJSON());

function graph(label: string) {
  return Response.json({ data: {
    subjects: [], diagnostics: { active: 1 }, reviewCount: 0,
    lines: [{
      key: label, label, memberCount: 1, flags: ['active'], status: 'active',
      subjectIds: [], signal: { score5: 4, tier: 'high' },
    }],
  } });
}

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it('不等慢请求就能阅读，失败清单只取一个样本，失败时仍可重试', async () => {
  workspaceId = 'first';
  let settleTrend!: (r: Response) => void;
  const trend = new Promise<Response>(resolve => { settleTrend = resolve; });
  const failures: URL[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const request = new URL(url, 'http://local');
    if (request.pathname.endsWith('/graph')) return graph('当前进展');
    if (request.pathname.endsWith('/daily')) return trend;
    if (request.pathname.endsWith('/failures')) {
      failures.push(request);
      if (failures.length === 1) throw Error('offline');
      return Response.json([{ failureId: 'f' }]);
    }
    if (request.pathname.endsWith('/history')) return Response.json({ history: { series: [] } });
    return Response.json({ meeting: { ingested: 5 } });
  });
  await act(async () => { root = create(page()); });
  expect(text()).toContain('当前进展');
  expect(text()).toContain('暂时无法核实入库失败项');
  expect(failures[0].searchParams.get('limit')).toBe('1');
  expect(failures[0].searchParams.get('offset')).toBe('0');
  await act(async () => { settleTrend(Response.json([])); });
  await act(async () => root.root.findByProps({ role: 'alert' }).findByType('button').props.onClick());
  expect(text()).toContain('查看入库失败');
  expect(text()).not.toContain('暂时无法核实入库失败项');
});

it('没有工作区不发起请求，换工作区时清空旧概览且忽略迟到的结果', async () => {
  workspaceId = null;
  let settleOld!: (r: Response) => void;
  const old = new Promise<Response>(resolve => { settleOld = resolve; });
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/graph')) return workspaceId === 'first' ? old : graph('新工作区');
    if (url.endsWith('/progress')) return Response.json({ meeting: { ingested: workspaceId === 'first' ? 821 : 7 } });
    if (url.includes('/history')) return Response.json({ history: { series: [] } });
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => { root = create(page()); });
  expect(fetcher).not.toHaveBeenCalled();
  workspaceId = 'first';
  await act(async () => root.update(page()));
  expect(text()).toContain('821');
  workspaceId = 'second';
  await act(async () => root.update(page()));
  await act(async () => { settleOld(graph('过期故事线')); });
  expect(text()).toContain('新工作区');
  expect(text()).not.toMatch(/过期故事线|821/);
});

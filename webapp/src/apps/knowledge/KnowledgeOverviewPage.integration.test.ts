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
const toggleTrends = async (open: boolean) => act(async () => {
  root.root.findAllByType('details')[1].props.onToggle({ currentTarget: { open } });
});
const retry = async () => act(async () => root.root.findByProps({ role: 'alert' }).findByType('button').props.onClick());

function overview(label: string) {
  return Response.json({ data: {
    lineCount: 14, subjects: [], diagnostics: { active: 1 }, reviewCount: 0,
    highlights: [{ key: label, label, memberCount: 1, flags: ['active'], subjectNames: [], score5: 4 }],
  } });
}
const qc = () => Response.json({ data: { latest: { day: '2026-12-08', status: 'warn', overall: 63 }, deltaOverall: -7 } });

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it('首屏只加载轻量摘要、最新质检、入库进度和失败样本，重试仅请求失败项', async () => {
  workspaceId = 'first';
  const requests: URL[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const request = new URL(url, 'http://local');
    requests.push(request);
    if (request.pathname.endsWith('/overview')) return overview('当前进展');
    if (request.pathname.endsWith('/overview/qc')) return qc();
    if (request.pathname.endsWith('/failures')) {
      if (requests.filter(r => r.pathname.endsWith('/failures')).length === 1) throw Error('offline');
      return Response.json([{ failureId: 'f' }]);
    }
    return Response.json({ meeting: { ingested: 5 } });
  });
  await act(async () => { root = create(page()); });
  expect(requests.map(r => r.pathname).sort()).toEqual([
    '/api/v1/knowledge/ingest/failures', '/api/v1/knowledge/ingest/progress',
    '/api/v1/knowledge/overview', '/api/v1/knowledge/overview/qc',
  ]);
  expect(text()).toContain('当前进展');
  expect(text()).toContain('14 条故事线');
  expect(text()).toContain('预警');
  expect(text()).toContain('63%');
  expect(text()).toContain('暂时无法核实入库失败项');
  const failed = requests.find(r => r.pathname.endsWith('/failures'))!;
  expect(failed.searchParams.get('limit')).toBe('1');
  expect(failed.searchParams.get('offset')).toBe('0');
  await retry();
  expect(requests).toHaveLength(5);
  expect(requests.at(-1)?.pathname).toBe(failed.pathname);
  expect(text()).toContain('查看入库失败');
  expect(text()).not.toContain('暂时无法核实入库失败项');
});

it('展开后才加载两项 30 天趋势，重开不重复请求，单项重试不影响其他在途请求', async () => {
  workspaceId = 'first';
  let settleTrend!: (r: Response) => void;
  const trend = new Promise<Response>(resolve => { settleTrend = resolve; });
  const requests: URL[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const request = new URL(url, 'http://local');
    requests.push(request);
    if (request.pathname.endsWith('/overview')) return overview('重点内容');
    if (request.pathname.endsWith('/overview/qc')) return qc();
    if (request.pathname.endsWith('/failures')) return Response.json([]);
    if (request.pathname.endsWith('/daily')) return trend;
    if (request.pathname.endsWith('/history')) {
      if (requests.filter(r => r.pathname.endsWith('/history')).length === 1) throw Error('offline');
      return Response.json({ history: { series: [] } });
    }
    return Response.json({ meeting: { ingested: 5 } });
  });
  await act(async () => { root = create(page()); });
  await toggleTrends(true);
  expect(requests.slice(4).map(r => r.search)).toEqual(['?days=30', '?days=30']);
  expect(text()).toContain('质检历史加载失败');
  expect(text()).toContain('预警');
  await retry();
  expect(requests).toHaveLength(7);
  expect(requests.at(-1)?.pathname).toMatch(/\/qc\/history$/);
  await act(async () => { settleTrend(Response.json([{ day: '2026-12-08', meeting: 181, document: 0, discussion: 0 }])); });
  expect(text()).toContain('181');
  expect(text()).toContain('重点内容');
  expect(text()).not.toContain('质检历史加载失败');
  await toggleTrends(false);
  await toggleTrends(true);
  expect(requests).toHaveLength(7);
});

it('没有工作区不发起请求，换工作区时清空旧概览且忽略迟到的结果', async () => {
  workspaceId = null;
  let settleOld!: (r: Response) => void;
  const old = new Promise<Response>(resolve => { settleOld = resolve; });
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/overview')) return workspaceId === 'first' ? old : overview('新工作区');
    if (url.endsWith('/progress')) return Response.json({ meeting: { ingested: workspaceId === 'first' ? 821 : 7 } });
    if (url.endsWith('/overview/qc')) return qc();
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
  await act(async () => { settleOld(overview('过期故事线')); });
  expect(text()).toContain('新工作区');
  expect(text()).not.toMatch(/过期故事线|821/);
});

import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StoriesPage, StoryDetailPage } from '../src/apps/knowledge/StoriesPage';
const ctx = vi.hoisted(() => ({ workspaceId: 'w', loading: false }));
vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => ctx }));
const tabs = ['概览', '时间线', '因果图', '节点管理', '5W2H', '共识分歧', '事实核查', '相关文档', '信息图'];
const meta = { source: 'staged', display_state: 'ok', freshness: null };
const line = {
  key: 'route:a',
  label: '配送跟进',
  topicLabel: '交付',
  subjectNames: ['团队'],
  memberCount: 1,
  lastAt: '2026-02-01',
  signal: { tier: 'high', score5: 4 },
  content: { qualified: true, reasons: [] },
  status: 'stable',
};
const node = {
  key: '["document","d"]',
  kind: 'document',
  id: 'd',
  title: '配送单据',
  at: '2026-02-01',
  signalTier: 'high',
  pinned: false,
  origins: ['route:a'],
  memberIds: [],
};
let root: ReturnType<typeof create>,
  calls: { url: URL; method: string; body: any }[],
  failed: boolean,
  editable: boolean;
beforeEach(() => {
  calls = [];
  failed = false;
  editable = true;
  ctx.workspaceId = 'w';
  let goal = { text: '待确认目标', revision: 0, confirmed: false },
    members = [node];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input, opt) => {
      const url = new URL(input, 'http://local'),
        method = opt.method,
        body = opt.body && JSON.parse(opt.body);
      calls.push({ url, method, body });
      if (url.pathname.endsWith('/summary'))
        return new Response(
          JSON.stringify({
            meta,
            data: {
              goal,
              status: method === 'GET' ? 'evidence' : 'disabled',
              synthesis: null,
              coverage: { members: 1, available: 1, sampled: 1, sampledMembers: 1 },
              sections: {
                judgments: [],
                conclusions: [],
                facts: [{ text: '单据原文', label: '第 1 页', detail: '', source: node }],
                fiveW2H: [],
                checks: [],
              },
            },
          }),
        );
      if (method === 'PATCH') {
        if (failed) return new Response(JSON.stringify({ message: '目标已变更' }), { status: 409 });
        if (url.pathname.endsWith('/goal')) goal = { text: body.text, confirmed: true, revision: 1 };
        else members = body.included ? [node] : [];
        return new Response('{}');
      }
      const data = url.pathname.endsWith('/detail')
        ? {
            ...line,
            goal,
            editable,
            members,
            analysis: [
              {
                id: 'd',
                fiveW2H: { who: '调度员' },
                consensus: ['同意验收'],
                divergence: ['日期不同'],
                tensions: [],
                claims: [{ claim: '已送达', status: 'unverified', evidence: '等待签收' }],
              },
            ],
            causality: {
              steps: [{ at: node.at, eventIds: [node.key], name: '验收单交付', summary: '1 份文档；本线最后一阶段', model: false }],
              edges: [],
              undated: [],
            },
            handoffs: [],
            relatedLines: [],
            documents: [
              { id: 'd', title: node.title, relation: 'member', lineKey: line.key, lineLabel: line.label },
            ],
          }
        : url.pathname.endsWith('/stream')
          ? {
              items: [{ ...node, lines: [{ key: line.key, label: line.label }] }],
              total: 1,
              offset: 0,
              limit: 30,
            }
          : url.pathname.endsWith('/nodes')
            ? { items: [node], total: 1, offset: 0, limit: 20 }
            : { items: [line], total: 31, offset: Number(url.searchParams.get('offset')), limit: 30 };
      return new Response(JSON.stringify({ data, meta }));
    }),
  );
});
afterEach(() => {
  if (root) act(() => root.unmount());
  vi.unstubAllGlobals();
});
const tree = (url: string) => (
  <MemoryRouter initialEntries={[url]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes>
      <Route path="/knowledge/storylines" element={<StoriesPage />} />
      <Route path="/knowledge/storylines/:key" element={<StoryDetailPage />} />
    </Routes>
  </MemoryRouter>
);
const visit = (url: string) =>
  act(async () => {
    root = create(tree(url));
  });
const by = (label: string) => root.root.findByProps({ 'aria-label': label });
const click = (label: string) => act(async () => by(label).props.onClick());
const change = (label: string, value: string) =>
  act(async () => by(label).props.onChange({ target: { value } }));
const screen = () => JSON.stringify(root.toJSON());
it('打开综述只读来源，显式生成才发起模型任务', async () => {
  await visit('/knowledge/storylines/route%3Aa?scopeId=s&source=document');
  await click('查看故事线综述');
  expect(screen()).toContain('单据原文');
  expect(calls.at(-1)?.method).toBe('GET');
  await click('生成综合判断');
  expect(calls.at(-1)?.method).toBe('POST');
  expect(calls.at(-1)?.url.searchParams.get('source')).toBe('document');
  expect(screen()).toContain('工作区未开启综述模型');
});
it('pages topics, changes to a chronological source stream, preserves scope in drilldowns', async () => {
  await visit('/knowledge/storylines?scopeId=s');
  expect(screen()).toContain('交付');
  expect(screen()).toContain('配送跟进');
  expect(
    root.root
      .findAllByType('a')
      .some((a) => a.props.href.includes('route%3Aa') && a.props.href.includes('scopeId=s')),
  ).toBe(true);
  await click('下一页');
  expect(calls.at(-1)?.url.searchParams.get('offset')).toBe('30');
  await click('时间流');
  expect(calls.at(-1)?.url.pathname).toBe('/api/v1/knowledge/storylines/stream');
  expect(screen()).toContain('配送单据');
  await change('来源类型', 'discussion');
  expect(calls.at(-1)?.url.searchParams.get('source')).toBe('discussion');
  expect(
    calls.every(
      (c) => c.url.searchParams.get('workspaceId') === 'w' && c.url.searchParams.get('scopeId') === 's',
    ),
  ).toBe(true);
});
it('模型判断带回节点引用，保留核查标签，记录失去访问权限后清除画面', async () => {
  await visit('/knowledge/storylines/route%3Aa?scopeId=s');
  await click('查看故事线综述');
  const item = { text: '本批收货记录', label: '待核验', detail: '待签收', source: node };
  const statement = { text: '交接仍需回执', citations: [item] };
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        data: {
          goal: { text: '人工目标', confirmed: true },
          status: 'generated',
          coverage: { members: 1, available: 1, sampled: 1, sampledMembers: 1 },
          synthesis: {
            goal: null,
            judgment: statement,
            conclusion: null,
            highlights: { facts: [], fiveW2H: [], checks: [item] },
          },
          sections: { judgments: [], conclusions: [], facts: [], fiveW2H: [], checks: [item] },
        },
      }),
    ),
  );
  await click('生成综合判断');
  expect(screen()).toContain('交接仍需回执');
  expect(screen()).toContain('待核验');
  expect(screen()).toContain('人工目标');
  expect(
    root.root
      .findAllByType('a')
      .some((a) => a.props.href.includes('/knowledge/nodes/d?') && a.props.href.includes('scopeId=s')),
  ).toBe(true);
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 404 }));
  await click('生成综合判断');
  expect(screen()).not.toContain('交接仍需回执');
});
it('renders each evidence tab from the detail response and saves a confirmed goal and typed membership edits', async () => {
  await visit('/knowledge/storylines/route%3Aa?scopeId=s');
  for (const t of tabs) expect(by(t)).toBeTruthy();
  await change('故事线目标', '人工验收');
  await click('确认目标');
  expect(screen()).toContain('已确认');
  for (const [tab, content] of [
    ['时间线', '配送单据'],
    ['因果图', '配送单据'],
    ['5W2H', '调度员'],
    ['共识分歧', '日期不同'],
    ['事实核查', '等待签收'],
    ['相关文档', '配送单据'],
  ]) {
    await click(tab);
    expect(screen()).toContain(content);
  }
  expect(root.root.findAllByType('a').some((a) => a.props.href === '/assets/d')).toBe(true);
  await click('信息图');
  expect(by('生成信息图')).toBeTruthy();
  expect(calls.some(c => c.url.pathname.endsWith('/infographic'))).toBe(false);
  await click('节点管理');
  await click('移出 配送单据');
  await change('来源 ID', 'd');
  await click('纳入本线');
  expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
    { text: '人工验收', revision: 0 },
    { kind: 'document', id: 'd', included: false },
    { kind: 'document', id: 'd', included: true },
  ]);
  expect(calls.every((c) => c.url.searchParams.get('scopeId') === 's')).toBe(true);
});
it('keeps stale edits visible for correction, handles read-only schemas and clears on workspace change', async () => {
  await visit('/knowledge/storylines/route%3Aa');
  failed = true;
  await click('确认目标');
  expect(screen()).toContain('目标已变更');
  editable = false;
  await click('重新读取');
  expect(root.root.findAllByProps({ 'aria-label': '确认目标' })).toHaveLength(0);
  ctx.workspaceId = '';
  await act(async () => root.update(tree('/knowledge/storylines/route%3Aa')));
  expect(screen()).not.toContain('待确认目标');
});

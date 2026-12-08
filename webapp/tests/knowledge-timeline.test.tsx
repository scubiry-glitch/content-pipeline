import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { WorkspaceTimelinePage as TimelinePage } from '../src/apps/knowledge/WorkspaceTimelinePage';
const ws = vi.hoisted(() => ({ workspaceId: 'w', loading: false }));
vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => ws }));
const meta = { source: 'unknown', freshness: null, display_state: 'ok', proposed_relation_count: 0 };
let root: ReturnType<typeof create>, calls: { url: URL; method: string; body: any }[], editable: boolean;
beforeEach(() => {
  ws.workspaceId = 'w';
  calls = [];
  editable = true;
  let rules: any[] = [];
  vi.stubGlobal('fetch', async (input, opt) => {
    const url = new URL(input, 'http://local'),
      method = opt.method,
      body = opt.body && JSON.parse(opt.body);
    calls.push({ url, method, body });
    if (method === 'PUT') {
      const id = url.pathname.split('/').at(-1);
      rules = [
        {
          ...body,
          id,
          revision: body.revision + 1,
          matches: [{ id: 'd', title: '验收讨论', hasTimeline: true }],
        },
      ];
      return new Response(JSON.stringify(rules[0]));
    }
    if (method === 'DELETE') {
      rules = [];
      return new Response('{}');
    }
    const data = url.pathname.endsWith('/rules')
      ? { rules, editable, groups: ['g'] }
      : url.pathname.endsWith('/chains')
        ? {
            rules: [{ id: 'r', name: '验收规则' }],
            chains: [
              {
                id: 'd',
                title: '验收讨论',
                groupId: 'g',
                signalTier: 'high',
                ruleIds: ['r'],
                lines: [{ key: 'line', label: '试点线' }],
                entries: [
                  {
                    ordinal: 1,
                    event: '交付',
                    at: '2026-03-01',
                    summary: '收到回执',
                    facts: ['已签收'],
                    decisions: ['开始验收'],
                    actions: [],
                    viewpoints: [],
                    causedBy: [],
                    ledTo: [],
                    perspectiveShift: '',
                    tension: '',
                    expertReview: null,
                    tracking: [],
                  },
                ],
              },
            ],
          }
        : { lanes: [], events: [], undated: [], edges: [], lineEdges: [] };
    return new Response(JSON.stringify({ data, meta }));
  });
});
afterEach(() => {
  if (root) act(() => root.unmount());
  vi.unstubAllGlobals();
});
const tree = (url: string) => (
  <MemoryRouter initialEntries={[url]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <TimelinePage />
  </MemoryRouter>
);
const visit = (url: string) =>
  act(async () => {
    root = create(tree(url));
  });
const by = (s: string) => root.root.findByProps({ 'aria-label': s });
const click = (s: string) => act(async () => by(s).props.onClick());
const change = (s: string, v: string) => act(async () => by(s).props.onChange({ target: { value: v } }));
const screen = () => JSON.stringify(root.toJSON());
it('在同一范围切换泳道、讨论事件和全局日期顺序，进入原线时带上范围', async () => {
  await visit('/knowledge/timeline?scopeId=s&source=document');
  expect(screen()).toContain('暂无时间轴数据');
  await click('讨论时间链');
  expect(screen()).toContain('验收讨论');
  expect(screen()).toContain('已签收');
  expect(
    root.root.findAllByType('a').some((a) => a.props.href?.includes('line?scopeId=s&source=discussion')),
  ).toBe(true);
  await click('按日期查看');
  expect(screen()).toContain('开始验收');
  expect(
    calls.every(
      (c) => c.url.searchParams.get('workspaceId') === 'w' && c.url.searchParams.get('scopeId') === 's',
    ),
  ).toBe(true);
  expect(calls.at(-1)?.url.searchParams.get('source')).toBe('discussion');
});
it('创建、修改、停用和删除规则，删除前指明目标，写请求固定在工作区', async () => {
  await visit('/knowledge/timeline?view=rules&scopeId=s');
  await click('新增规则');
  await change('规则名称', '验收跟进');
  await change('关键词', '验收');
  await change('群 ID', 'g');
  await click('保存规则');
  expect(screen()).toContain('验收讨论');
  await click('编辑 验收跟进');
  await change('规则类型', 'cross-group-keyword');
  await click('保存规则');
  await click('停用 验收跟进');
  await click('删除 验收跟进');
  expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  await click('确认删除 验收跟进');
  const writes = calls.filter((c) => c.method !== 'GET');
  expect(writes.map((w) => w.method)).toEqual(['PUT', 'PUT', 'PUT', 'DELETE']);
  expect(writes[0].body).toMatchObject({ revision: 0, groupIds: ['g'], enabled: true });
  expect(writes[1].body).toMatchObject({ revision: 1, type: 'cross-group-keyword', groupIds: [] });
  expect(writes[2].body).toMatchObject({ revision: 2, enabled: false });
  expect(writes[3].url.searchParams.get('revision')).toBe('3');
  expect(
    writes.every((c) => c.url.searchParams.get('workspaceId') === 'w' && !c.url.searchParams.has('scopeId')),
  ).toBe(true);
});
it('正式库迁移前仅可读取，切换工作区清除上一工作区结果', async () => {
  editable = false;
  await visit('/knowledge/timeline?view=rules');
  expect(root.root.findAllByProps({ 'aria-label': '新增规则' })).toHaveLength(0);
  ws.workspaceId = '';
  await act(async () => root.update(tree('/knowledge/timeline?view=rules')));
  expect(screen()).toContain('请选择工作区');
});

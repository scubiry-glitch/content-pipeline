import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GraphPage } from '../src/apps/knowledge/GraphPage';
const ctx = vi.hoisted(() => ({ workspaceId: 'ws', loading: false }));
vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => ctx }));
let root: ReturnType<typeof create>, calls: { url: URL; method: string; body: any }[];
let available: boolean, rejected: boolean;
beforeEach(() => {
  calls = [];
  ctx.workspaceId = 'ws';
  available = true;
  rejected = false;
  let owner = 'a',
    name = '初始主体',
    domain = 'd1';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input, init) => {
      const url = new URL(input, 'http://local'),
        method = init.method,
        body = init.body && JSON.parse(init.body);
      calls.push({ url, method, body });
      if (method === 'PATCH') {
        if (rejected) return new Response(JSON.stringify({ message: '工作区已切换' }), { status: 403 });
        if (url.pathname.endsWith('/name')) name = body.name;
        if (url.pathname.endsWith('/domain')) domain = body.domainId;
        if (url.pathname.endsWith('/subject')) owner = body.subjectId;
        return new Response('{}');
      }
      const meta = { display_state: 'ok', source: 'staged', freshness: null };
      if (url.pathname.endsWith('/storylines/k'))
        return new Response(
          JSON.stringify({ data: { members: [{ kind: 'document', id: 'doc', title: '可见材料' }] }, meta }),
        );
      const subjects = [
        { id: 'a', name },
        { id: 'b', name: '目标主体' },
      ];
      return new Response(
        JSON.stringify({
          meta,
          data: {
            domains: [{ id: domain, name: domain === 'd1' ? '业务域' : '目标域', subjectIds: [owner] }],
            subjects: subjects.filter((s) => s.id === owner),
            topics: [{ id: 't', label: '交付' }],
            groups: [{ id: 'g', name: '进度', axis: 'projects', lines: ['k'] }],
            lines: [
              {
                key: 'k',
                label: '交付进展',
                subjectIds: [owner],
                groupIds: ['g'],
                topicId: 't',
                memberCount: 1,
                status: 'dirty',
                flags: ['dirty', 'new'],
                content: { qualified: false, reasons: ['证据厚度不足'] },
                signal: { score5: 3 },
                dirtyReasons: ['缺少确认议题'],
                splitPeers: [],
                okrMatches: [],
              },
            ],
            diagnostics: { dirty: 1, new: 1 },
            reviewCount: 0,
            editing: {
              subjects,
              domains: [
                { id: 'd1', name: '业务域' },
                { id: 'd2', name: '目标域' },
              ],
              moveLine: available,
              moveDomain: available,
            },
          },
        }),
      );
    }),
  );
});
afterEach(() => {
  if (root) act(() => root.unmount());
  vi.unstubAllGlobals();
});
const screen = () => JSON.stringify(root.toJSON());
const by = (label: string) => root.root.findByProps({ 'aria-label': label });
const visit = async () =>
  act(async () => {
    root = create(
      <MemoryRouter
        initialEntries={['/knowledge/graph?scopeId=test-scope']}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <GraphPage />
      </MemoryRouter>,
    );
  });
const click = (label: string) => act(async () => by(label).props.onClick());
const change = (label: string, value: string) =>
  act(async () => by(label).props.onChange({ target: { value } }));

it('renders domain, subject, concept, topic and evidence with overlapping diagnosis filters', async () => {
  await visit();
  for (const name of ['业务域', '初始主体', '进度', '交付进展', '缺少确认议题'])
    expect(screen()).toContain(name);
  expect(calls).toHaveLength(1);
  await click('展开成员 交付进展');
  expect(screen()).toContain('可见材料');
  await change('生长诊断', 'stable');
  expect(screen()).not.toContain('交付进展');
  await change('生长诊断', 'new');
  expect(screen()).toContain('交付进展');
  expect(calls.every((c) => c.method === 'GET' && c.url.searchParams.get('scopeId') === 'test-scope')).toBe(
    true,
  );
});
it('renames, moves a subject to a domain, and moves the line through workspace-scoped endpoints', async () => {
  await visit();
  await click('改名 初始主体');
  await change('主体新名称', '新名称');
  await click('保存调整');
  expect(screen()).toContain('新名称');
  await click('移领域 新名称');
  await change('目标领域', 'd2');
  await click('保存调整');
  expect(screen()).toContain('目标域');
  await click('移线 交付进展');
  await change('目标主体', 'b');
  await click('保存调整');
  const writes = calls.filter((c) => c.method === 'PATCH');
  expect(writes.map((w) => w.url.pathname)).toEqual([
    '/api/v1/knowledge/subjects/a/name',
    '/api/v1/knowledge/subjects/a/domain',
    '/api/v1/knowledge/storylines/k/subject',
  ]);
  expect(writes.every((w) => w.url.searchParams.get('workspaceId') === 'ws')).toBe(true);
  expect(writes[2].url.searchParams.get('scopeId')).toBe('test-scope');
  expect(writes.map((w) => w.body)).toEqual([{ name: '新名称' }, { domainId: 'd2' }, { subjectId: 'b' }]);
  expect(screen()).toContain('目标主体');
  expect(screen()).not.toContain('新名称');
});
it('keeps the tree readable before migrations, reports failed edits and omits stale workspace results', async () => {
  available = false;
  await visit();
  expect(root.root.findAllByProps({ 'aria-label': '移线 交付进展' })).toHaveLength(0);
  expect(root.root.findAllByProps({ 'aria-label': '移领域 初始主体' })).toHaveLength(0);
  rejected = true;
  await click('改名 初始主体');
  await change('主体新名称', '未保存');
  await click('保存调整');
  expect(root.root.findByProps({ role: 'alert' }).children.join('')).toContain('工作区已切换');
  ctx.workspaceId = '';
  await act(async () =>
    root.update(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <GraphPage />
      </MemoryRouter>,
    ),
  );
  expect(screen()).not.toContain('交付进展');
  expect(screen()).toContain('请选择工作区');
});

import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { pivotDimensions } from '../../api/src/modules/content-library/views/pivot';
import { PivotPage } from '../src/apps/knowledge/PivotPage';
import { CapabilityMatrixPage } from '../src/apps/knowledge/CapabilityMatrixPage';

const context = vi.hoisted(() => ({ workspaceId: 'ws-a', loading: false }));
vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => context }));

const subjects = [
  { id: 's1', label: '主体甲', total: 5 },
  { id: 's2', label: '主体乙', total: 2 },
];
const sources = [
  { id: 'document', label: 'document', total: 3 },
  { id: 'discussion', label: 'discussion', total: 4 },
];
const cells = [
  { row: 's1', col: 'document', count: 1 },
  { row: 's1', col: 'discussion', count: 4 },
  { row: 's2', col: 'document', count: 2 },
];
const projects = [
  { key: 'scope:p', label: '一组', scopeId: 'p', source: 'scope' },
  { key: 'program:q', label: '二组', scopeId: null, source: 'facet' },
];
const matrix = {
  projects,
  rows: [
    {
      capabilityId: 'c1',
      capabilityName: '检索',
      domainName: '研发',
      total: 3,
      cells: projects.map((p) => ({ projectKey: p.key, documentCount: 2 })),
    },
    { capabilityId: 'c2', capabilityName: '归档', total: 0, cells: [] },
  ],
  holes: 2,
  untaggedDocuments: 1,
};
const reply = (value: unknown) => new Response(JSON.stringify(value));
let root: ReturnType<typeof create>;
let urls: URL[];
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => {
  context.workspaceId = 'ws-a';
  urls = [];
  fetcher = vi.fn(async (input: string) => {
    const u = new URL(input, 'http://local');
    urls.push(u);
    if (u.pathname.endsWith('/matrix/cell'))
      return reply({ documents: [{ id: 'doc-id', title: '单元格资料', is_meeting: true }] });
    if (u.pathname.endsWith('/matrix/capability-project')) return reply(matrix);
    const row = u.searchParams.get('row'),
      col = u.searchParams.get('col');
    const source = u.searchParams.get('source');
    const swap = row === 'nodeType',
      empty = row === 'month' || source === 'meeting_question';
    const onlyDiscussion = source === 'discussion';
    const rows = onlyDiscussion ? [{ ...subjects[0], total: 4 }] : subjects;
    const cols = onlyDiscussion ? [sources[1]] : sources;
    const selected = onlyDiscussion ? cells.filter((c) => c.col === 'discussion') : cells;
    return reply({
      data: {
        row,
        col,
        dimensions: pivotDimensions,
        pairCount: onlyDiscussion ? 4 : 6,
        countedPairs: empty ? 0 : onlyDiscussion ? 4 : 6,
        rows: empty ? [] : swap ? cols : rows,
        cols: empty ? [] : swap ? rows : cols,
        cells: empty ? [] : swap ? selected.map((c) => ({ ...c, row: c.col, col: c.row })) : selected,
        grandTotal: empty ? 0 : onlyDiscussion ? 4 : 7,
      },
      meta: { source: 'staged', display_state: empty ? 'empty' : 'ok', freshness: null },
    });
  });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  if (root) act(() => root.unmount());
  vi.unstubAllGlobals();
});
function app(url: string) {
  return (
    <MemoryRouter initialEntries={[url]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/knowledge/pivot" element={<PivotPage />} />
        <Route path="/knowledge/matrix" element={<CapabilityMatrixPage />} />
      </Routes>
    </MemoryRouter>
  );
}
async function visit(url: string) {
  await act(async () => {
    root = create(app(url));
  });
}
const byLabel = (label: string) => root.root.findByProps({ 'aria-label': label });
const total = () => root.root.findByType('tfoot').findAllByType('td').at(-1)!.children.join('');
const change = (label: string, value: string) =>
  act(async () => byLabel(label).props.onChange({ target: { value } }));
const click = (label: string) => act(async () => byLabel(label).props.onClick());

it('shows the API cell total, applies axis filters to all totals and transposes the selection', async () => {
  await visit('/knowledge/pivot');
  expect(urls[0].pathname).toBe('/api/v1/knowledge/pivot');
  expect(urls[0].searchParams.get('workspaceId')).toBe('ws-a');
  for (const name of ['行维度', '列维度']) {
    expect(
      byLabel(name)
        .findAllByType('option')
        .map((o) => o.props.value)
        .sort(),
    ).toEqual([...pivotDimensions].sort());
  }
  expect(total()).toBe('7');
  expect(
    root.root
      .findByType('tfoot')
      .findAllByType('td')
      .map((n) => n.children.join('')),
  ).toEqual(['3', '4', '7']);
  await change('筛选行', '主体甲');
  expect(total()).toBe('5');
  await change('筛选列', '讨论');
  expect(total()).toBe('4');
  await click('互换行列');
  expect(byLabel('筛选列').props.value).toBe('主体甲');
  expect(total()).toBe('4');
  expect(urls.at(-1)!.searchParams.get('col')).toBe('subject');
});
it('chooses dimensions and sources and displays their actual empty states', async () => {
  await visit('/knowledge/pivot');
  await change('行维度', 'month');
  expect(urls.at(-1)!.searchParams.get('row')).toBe('month');
  expect(root.root.findAllByType('table')).toHaveLength(0);
  await change('行维度', 'subject');
  await change('来源类型筛选', 'discussion');
  expect(urls.at(-1)!.searchParams.get('source')).toBe('discussion');
  expect(total()).toBe('4');
  await change('来源类型筛选', 'meeting_question');
  expect(root.root.findAllByType('table')).toHaveLength(0);
});
it('preserves legacy project focus, holes, drilldown and links in both orientations', async () => {
  await visit('/knowledge/matrix?project=scope%3Ap');
  const header = root.root
    .findByType('thead')
    .findAllByType('th')
    .find((h) => h.props['data-focused']);
  expect(urls[0].searchParams.get('workspaceId')).toBe('ws-a');
  expect(header?.findByType('a').props.href).toContain('p');
  expect(total()).toBe('4');
  // 默认隐藏零值行列：归档（0 证据）整行不出现，取消勾选后恢复
  expect(root.root.findByType('tbody').findAllByType('tr')).toHaveLength(1);
  await act(async () => byLabel('隐藏零值').props.onChange({ target: { checked: false } }));
  expect(root.root.findByType('tbody').findAllByType('tr')).toHaveLength(2);
  await click('检索 × 一组：2 份');
  expect(urls.at(-1)!.searchParams.get('workspaceId')).toBe('ws-a');
  expect(urls.at(-1)!.searchParams.get('capabilityId')).toBe('c1');
  expect(urls.at(-1)!.searchParams.get('projectKey')).toBe('scope:p');
  expect(byLabel('单元格文档').findByType('a').props.href).toContain('doc-id');
  await click('互换行列');
  expect(root.root.findByType('tbody').findAllByType('tr')).toHaveLength(2);
  expect(total()).toBe('4');
  expect(byLabel('单元格文档').findByType('a').props.href).toContain('doc-id');
  expect(mainLinks()).toContain('/kb/pivot');
});
function mainLinks() {
  return root.root.findAllByType('a').map((a) => a.props.href);
}
it('does not show late cell results after a workspace change', async () => {
  let resolve!: (value: Response) => void;
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation((input: string) =>
    input.includes('/matrix/cell')
      ? new Promise<Response>((done) => {
          resolve = done;
        })
      : original(input),
  );
  const url = '/knowledge/matrix?project=scope%3Ap&capability=c1';
  await visit(url);
  expect(byLabel('单元格文档')).toBeTruthy();
  context.workspaceId = 'ws-b';
  fetcher.mockResolvedValue(reply({ projects: [], rows: [], holes: 0, untaggedDocuments: 0 }));
  await act(async () => root.update(app(url)));
  await act(async () => resolve(reply({ documents: [{ id: 'stale', title: '其他工作区文档' }] })));
  expect(root.root.findAllByProps({ 'aria-label': '单元格文档' })).toHaveLength(0);
  expect(root.root.findAllByType('table')).toHaveLength(0);
});

it('keeps the current workspace matrix when the previous request finishes later', async () => {
  const original = fetcher.getMockImplementation()!;
  let finish!: (r: Response) => void;
  fetcher.mockImplementationOnce(
    () =>
      new Promise<Response>((done) => {
        finish = done;
      }),
  );
  await visit('/knowledge/pivot');
  context.workspaceId = 'ws-b';
  await act(async () => root.update(app('/knowledge/pivot')));
  expect(urls.at(-1)!.searchParams.get('workspaceId')).toBe('ws-b');
  expect(total()).toBe('7');
  await act(async () => finish(await original('/api/v1/knowledge/pivot?row=month&col=subject')));
  expect(total()).toBe('7');
});
it('waits for a workspace and exposes a read error without a matrix', async () => {
  context.workspaceId = '';
  await visit('/knowledge/pivot');
  expect(fetcher).not.toHaveBeenCalled();
  context.workspaceId = 'ws-b';
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ message: '请选择工作区' }), { status: 403 }));
  await act(async () => root.update(app('/knowledge/pivot')));
  expect(root.root.findByProps({ role: 'alert' }).children.join('')).toContain('403');
  expect(root.root.findAllByType('table')).toHaveLength(0);
});

it('embedded 模式下不再渲染自身标题与导航（避免双层壳），非 embedded 导航指向 /kb 真实路由', async () => {
  await act(async () => {
    root = create(
      <MemoryRouter initialEntries={['/knowledge/matrix']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route path="/knowledge/matrix" element={<CapabilityMatrixPage embedded />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  expect(root.root.findAllByType('h1')).toHaveLength(0);
  expect(root.root.findAllByType('nav')).toHaveLength(0);
  expect(root.root.findAllByType('a').map((a) => a.props.href)).not.toContain('/knowledge/matrix');
  await act(async () => {
    root = create(app('/knowledge/matrix'));
  });
  expect(root.root.findAllByType('nav').length).toBeGreaterThan(0);
  expect(mainLinks()).toContain('/kb/matrix');
});

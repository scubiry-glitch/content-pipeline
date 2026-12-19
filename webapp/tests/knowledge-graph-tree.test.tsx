import React, { StrictMode } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GraphTreePage } from '../src/apps/knowledge/GraphTreePage';

let workspaceId = 'alpha';
let narrow = false;
let root: ReturnType<typeof create>;
let go: ReturnType<typeof useNavigate>;
let location: ReturnType<typeof useLocation>;
let graphReads: URL[];
let failedRead: boolean;
let requests: Array<{ url: URL; signal: AbortSignal; resolve: (r: Response) => void }>;

vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => ({ workspaceId }) }));
vi.mock('../src/apps/knowledge/KnowledgeShell', () => ({
  useKnowledgeShell: () => ({ insideShell: true, basePath: '/kb' }),
}));

const fixture = {
  domains: [{ id: 'd', name: '市场', subjectIds: ['s'] }],
  subjects: [{ id: 's', name: '产品' }, { id: 's2', name: '研发' }],
  topics: [{ id: 't1', label: '用户反馈' }], groups: [],
  lines: ['a', 'b'].map((key, i) => ({
    key, label: '测试故事线' + key, subjectIds: ['s'], topicId: 't1',
    flags: i ? ['active', 'anchor_candidate'] : ['dirty'], status: 'active',
    memberCount: 2, content: { qualified: true }, signal: { score5: 4 },
  })),
  diagnostics: { dirty: 1, active: 1, anchor_candidate: 1 }, reviewCount: 0,
};
const members = (title: string) => Response.json({ data: { members: [
  { kind: 'document', id: 'm 1', title, at: '2026-08-10' },
] } });

function Screen() {
  go = useNavigate();
  location = useLocation();
  return <GraphTreePage />;
}
const page = (search = '') => (
  <StrictMode>
    <MemoryRouter initialEntries={['/kb/graph?section=index' + (search ? '&' + search.slice(1) : '')]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Screen />
    </MemoryRouter>
  </StrictMode>
);
const mount = async (search?: string) => { await act(async () => { root = create(page(search)); }); };
const buttons = (name: string) => root.root.findAllByType('button').filter(b =>
  b.props['aria-label'] === name || b.children.filter(child => typeof child === 'string').join('').trim() === name,
);
const press = async (name: string, index = 0) => {
  const button = buttons(name)[index];
  expect(button, '缺少操作 ' + name).toBeDefined();
  await act(async () => button.props.onClick());
};
const text = () => JSON.stringify(root.toJSON());

beforeEach(() => {
  workspaceId = 'alpha';
  narrow = false;
  failedRead = false;
  graphReads = [];
  requests = [];
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: narrow, addEventListener() {}, removeEventListener() {} }),
  });
  vi.stubGlobal('fetch', async (path: string, opts: RequestInit) => {
    const url = new URL(path, 'http://local');
    if (url.pathname.endsWith('/graph')) {
      graphReads.push(url);
      if (failedRead) throw Error('private failure detail');
      return Response.json({ data: fixture, meta: { display_state: 'ok' } });
    }
    if (url.pathname.includes('/storylines/')) {
      // 模拟底层请求在取消后仍会返回，校验回填时的保护。
      return new Promise<Response>(resolve => requests.push({ url, signal: opts.signal!, resolve }));
    }
    return Response.json({});
  });
});
afterEach(() => {
  act(() => root?.unmount());
  vi.unstubAllGlobals();
});

it('同一条线收起后重开不接受第一次请求的迟到结果，其他展开项不受影响', async () => {
  await mount('?scopeId=s1');
  await press('展开证据');
  await press('展开证据');
  expect(requests).toHaveLength(2);
  await press('收起证据');
  expect(requests[0].signal.aborted).toBe(true);
  expect(requests[1].signal.aborted).toBe(false);
  await press('展开证据');
  expect(requests).toHaveLength(3);
  await act(async () => { requests[2].resolve(members('本次请求')); requests[1].resolve(members('另一条线')); });
  await act(async () => { requests[0].resolve(members('过期结果')); });
  expect(text()).toContain('本次请求');
  expect(text()).toContain('另一条线');
  expect(text()).not.toContain('过期结果');
});

it.each(['scopeId', 'workspaceId'])('改变 %s 后取消旧请求、移除旧编辑状态、隔离同名故事线', async field => {
  await mount('?scopeId=s1');
  await press('展开证据');
  await press('改主体');
  expect(root.root.findAllByProps({ role: 'dialog' })).toHaveLength(1);
  await act(async () => {
    if (field === 'scopeId') go('/kb/graph?section=index&scopeId=s2');
    else { workspaceId = 'beta'; root.update(page()); }
  });
  expect(requests[0].signal.aborted).toBe(true);
  expect(root.root.findAllByProps({ role: 'dialog' })).toHaveLength(0);
  await press('展开证据');
  expect(requests[1].url.searchParams.get(field)).toBe(field === 'scopeId' ? 's2' : 'beta');
  await act(async () => { requests[1].resolve(members('新范围')); });
  await act(async () => { requests[0].resolve(members('旧范围')); });
  expect(text()).toContain('新范围');
  expect(text()).not.toContain('旧范围');
});

it('窄屏先阅读和展开证据，更多筛选与编辑操作按需开启', async () => {
  narrow = true;
  await mount('?scopeId=project');
  expect(buttons('展开证据')).toHaveLength(2);
  expect(buttons('改主体')).toHaveLength(0);
  expect(text()).not.toMatch(/新建主体|移到主体|anchor_candidate:1|active:1/);
  expect(text()).toContain('dirty:1');
  await press('更多筛选');
  expect(text()).toContain('anchor_candidate:1');
  expect(text()).toContain('active:1');
  await act(async () => root.root.findByProps({ 'data-diag': 'active:1' }).props.onClick());
  expect(new URLSearchParams(location.search).get('scopeId')).toBe('project');
  expect(new URLSearchParams(location.search).get('diag')).toBe('active');
  await press('收起筛选');
  expect(root.root.findByProps({ 'data-diag': 'active:1' }).props['aria-pressed']).toBe(true);
  await press('编辑图谱');
  for (const action of ['新建主体', '改主体', '移领域', '移到主体', '移线']) {
    expect(text()).toContain(action);
  }
  await press('改主体');
  await press('取消');
  await press('完成编辑');
  expect(buttons('改主体')).toHaveLength(0);
  expect(buttons('展开证据')).toHaveLength(1);
});

it('窄屏深链保留所选低优先级诊断，节点返回链接保留图谱筛选', async () => {
  narrow = true;
  await mount('?scopeId=project&q=b&diag=anchor_candidate');
  expect(root.root.findByProps({ 'data-diag': 'anchor_candidate:1' }).props['aria-pressed']).toBe(true);
  expect(text()).not.toContain('active:1');
  await press('展开证据');
  await act(async () => { requests[0].resolve(members('查看这份证据')); });
  await press('查看这份证据');
  expect(location.pathname).toBe('/kb/nodes/m%201');
  expect(new URLSearchParams(location.search).get('returnTo')).toBe('/kb/graph?section=index&scopeId=project&q=b&diag=anchor_candidate');
});

it('图谱与成员读取失败均可重试，无须刷新整个应用', async () => {
  failedRead = true;
  await mount();
  expect(text()).not.toContain('private failure detail');
  failedRead = false;
  await press('重试');
  expect(graphReads).toHaveLength(2);
  await press('展开证据');
  await act(async () => { requests[0].resolve(Response.json({ message: 'internal detail' }, { status: 500 })); });
  expect(text()).not.toContain('internal detail');
  await press('重试');
  await act(async () => { requests[1].resolve(members('重新加载成功')); });
  expect(text()).toContain('重新加载成功');
  expect(graphReads).toHaveLength(2);
});

it('主体编辑在弹窗内提示输入问题，确认保存后重新读取并取消旧成员请求', async () => {
  await mount('?scopeId=s1&q=a');
  await press('展开证据');
  await press('改主体');
  const change = async (value: string) => {
    await act(async () => root.root.findByProps({ 'aria-label': '主体名称' }).props.onChange({ target: { value } }));
  };
  await change('  ');
  await press('确认写入');
  const dialog = root.root.findByProps({ role: 'dialog' });
  expect(dialog.findByProps({ role: 'alert' }).children.join('')).toContain('主体名称不能为空');
  expect(graphReads).toHaveLength(1);
  await change('测试主体');
  await press('确认写入');
  expect(graphReads).toHaveLength(2);
  expect(graphReads[1].searchParams.get('scopeId')).toBe('s1');
  expect(requests[0].signal.aborted).toBe(true);
  expect(text()).toContain('测试主体');
  expect(buttons('展开证据')).toHaveLength(1);
  await act(async () => { requests[0].resolve(members('保存前证据')); });
  expect(text()).not.toContain('保存前证据');
});

it('旧诊断和搜索直达树，清空最后一个筛选仍在索引管理', async () => {
  await mount();
  await act(async () => go('/kb/graph?diag=dirty&scopeId=s1'));
  expect(buttons('展开证据')).toHaveLength(1);
  await act(async () => root.root.findAllByType('button').find(b => b.children.join('').includes('全部（'))!.props.onClick());
  expect(buttons('展开证据')).toHaveLength(2);
  await act(async () => go('/kb/graph?q=b&scopeId=s1'));
  expect(buttons('展开证据')).toHaveLength(1);
  await act(async () => root.root.findByProps({ 'aria-label': '搜索图谱节点' }).props.onChange({ target: { value: '' } }));
  expect(buttons('展开证据')).toHaveLength(2);
  expect(new URLSearchParams(location.search).get('scopeId')).toBe('s1');
});

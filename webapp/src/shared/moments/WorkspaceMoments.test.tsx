import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { WorkspaceMoments } from './WorkspaceMoments';

const { get, auth } = vi.hoisted(() => ({
  get: vi.fn(),
  auth: { user: { id: 'u' }, currentWorkspace: { id: 'ws' as string | null } },
}));
vi.mock('../../api/client', () => ({ default: { get } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const first = {
  id: 'm1', sourceType: 'meeting', sourceId: 'first', sourceTitle: '试读交流',
  sourceAt: '2026-05-12T20:15:00Z', kind: 'glimmer', turn: 4,
  quote: '阳光正好落在手稿上。', body: '手稿被照亮了。', title: '窗下的手稿', hasImage: false,
};
const second = {
  ...first, id: 'm2', kind: 'letter', sourceType: 'document', sourceId: 'd/2',
  sourceTitle: '手稿', title: '日后重读', quote: '两周后再来读读这页。', turn: null,
};
let tree: ReactTestRenderer;
const output = () => JSON.stringify(tree.toJSON());
const card = () => tree.root.findByType('article');
const click = (label: string) => act(async () => {
  tree.root.findByProps({ 'aria-label': label }).props.onClick();
});
async function mount() {
  await act(async () => {
    const view = <MemoryRouter><WorkspaceMoments /></MemoryRouter>;
    if (tree) tree.update(view);
    else tree = create(view);
  });
}
beforeEach(() => {
  get.mockReset();
  auth.currentWorkspace.id = 'ws';
  auth.user.id = 'u';
});
afterEach(() => {
  if (tree) act(() => tree.unmount());
  tree = undefined!;
});

it('全部信笺按需加载，目录可翻到第 25 张，按文体查找超出首屏的信笺', async () => {
  const others = Array.from({ length: 23 }, (_, i) => ({
    ...first, id: 'extra' + i, title: '第' + (i + 2) + '张', kind: i === 0 ? 'echo' : 'highlight',
  }));
  const batch = [first, ...others];
  get.mockResolvedValueOnce({ items: batch, nextCursor: 'more' })
    .mockResolvedValueOnce({ items: [others[22], second], nextCursor: null })
    .mockResolvedValueOnce({ items: [second], nextCursor: null });
  await mount();
  expect(get).toHaveBeenCalledWith('/moments', expect.objectContaining({ params: { workspaceId: 'ws', view: 'archive' } }));
  expect(get).toHaveBeenCalledTimes(1);
  expect(output()).toContain('全部信笺');
  expect(tree.root.findByProps({ role: 'status' }).children.join('')).toContain('已加载 24 张');
  expect(card().findByType('a').props.href).toBe('/meeting/first/c?tab=transcript&turn=4');
  await click('下一张');
  expect(card().props['data-kind']).toBe('echo');
  await click('加载更早的信笺');
  expect(get.mock.calls[1][1].params).toEqual({ workspaceId: 'ws', view: 'archive', cursor: 'more' });
  expect(tree.root.findByProps({ role: 'status' }).children.join('')).toContain('共 25 张');
  expect(tree.root.findAllByType('li')).toHaveLength(25);
  expect(output()).not.toContain('加载更早的信笺');
  await click('阅读第 25 张');
  expect(card().findByType('a').props.href).toBe('/kb/nodes/d%2F2?kind=document');
  await click('寄往日后');
  expect(get.mock.calls[2][1].params).toEqual({ workspaceId: 'ws', view: 'archive', kind: 'letter' });
  expect(card().findByType('blockquote').children).toEqual([second.quote]);
  expect(get).toHaveBeenCalledTimes(3);
});

it('续页失败重试原游标，筛选改变后旧页即使迟到也不混入', async () => {
  let finish!: (response: unknown) => void;
  get.mockResolvedValueOnce({ items: [first], nextCursor: 'older' })
    .mockRejectedValueOnce(Error('超时'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ items: [second], nextCursor: null });
  await mount();
  await click('加载更早的信笺');
  expect(output()).toContain(first.quote);
  await click('重试');
  expect(get.mock.calls[2][1].params.cursor).toBe('older');
  expect(output()).not.toContain('加载更早的信笺');
  await click('寄往日后');
  expect(get.mock.calls[2][1].signal.aborted).toBe(true);
  await act(async () => finish({ items: [first], nextCursor: null }));
  expect(output()).toContain(second.quote);
  expect(output()).not.toContain(first.quote);
});

it('没有该文体时仍可切回全部，不误报整个工作区为空', async () => {
  get.mockResolvedValueOnce({ items: [first] }).mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ items: [first] });
  await mount();
  await click('寄往日后');
  expect(tree.root.findByProps({ role: 'status' }).children.join('')).toContain('还没有「寄往日后」');
  expect(tree.root.findAllByType('article')).toHaveLength(0);
  await click('全部');
  expect(card().props['data-kind']).toBe('glimmer');
});

it('未选择工作区不读取，加载失败可重试，空工作区显示自动开启说明和两种入口', async () => {
  auth.currentWorkspace.id = null;
  await mount();
  expect(get).not.toHaveBeenCalled();
  expect(output()).toContain('选择工作区');
  auth.currentWorkspace.id = 'new';
  get.mockRejectedValueOnce(Error('私有错误')).mockResolvedValueOnce({ items: [] });
  await mount();
  expect(output()).not.toContain('私有错误');
  expect(tree.root.findByProps({ role: 'alert' })).toBeTruthy();
  await click('重试');
  expect(output()).toContain('新建的工作区');
  expect(output()).toContain('自动开启');
  expect(tree.root.findAllByType('a').map(a => a.props.href)).toEqual(['/meeting/new', '/kb/ingest']);
  expect(get.mock.calls[1][1].params.workspaceId).toBe('new');
});

it('更换工作区或用户，立即清空卡片与筛选，并丢弃延迟返回的旧列表', async () => {
  let finish!: (value: unknown) => void;
  get.mockResolvedValueOnce({ items: [first] })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ items: [second] });
  await mount();
  auth.currentWorkspace.id = 'new';
  await mount();
  expect(output()).not.toContain(first.title);
  expect(output()).toContain('正在读取');
  auth.user.id = 'other';
  await mount();
  expect(get.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => finish({ items: [first] }));
  expect(output()).not.toContain(first.quote);
  expect(output()).toContain(second.quote);
  expect(tree.root.findByProps({ 'aria-label': '全部' }).props['aria-pressed']).toBe(true);
});

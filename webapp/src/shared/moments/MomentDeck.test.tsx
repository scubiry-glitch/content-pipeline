import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { MomentDeck } from './MomentDeck';

const { get, auth } = vi.hoisted(() => ({
  get: vi.fn(),
  auth: { user: { id: 'u' }, currentWorkspace: { id: 'ws' as string | null } },
}));
vi.mock('../../api/client', () => ({ default: { get } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const moment = {
  id: 'm/1', sourceType: 'meeting', sourceId: 'm1', sourceTitle: '试读交流',
  sourceAt: '2026-05-12T20:15:00Z', createdAt: '2026-06-01T00:00:00Z', kind: 'glimmer',
  quote: '我想把那张手稿留下来。', body: '一张手稿，留下了大家最早的想法。', title: '留下那张手稿', turn: 0, hasImage: false,
};
const doc = { ...moment, kind: 'letter', id: 'm2', sourceType: 'document', sourceId: 'd/2',
  sourceTitle: '手稿', sourceAt: null, turn: null, quote: '字里行间，还能看到修改的痕迹。' };
let tree: ReactTestRenderer;
const output = () => JSON.stringify(tree.toJSON());
const link = () => tree.root.findByType('a').props.href;
async function mount(deck = <MomentDeck />) {
  await act(async () => {
    const view = <MemoryRouter>{deck}</MemoryRouter>;
    if (tree) tree.update(view);
    else tree = create(view);
  });
}
async function page(label = '下一张') {
  await act(async () => tree.root.findByProps({ 'aria-label': label }).props.onClick());
}
beforeEach(() => {
  get.mockReset();
  auth.currentWorkspace.id = 'ws';
});
afterEach(() => {
  if (tree) act(() => tree.unmount());
  tree = undefined!;
});

it('首页四种时刻手动翻阅，保留原话、原始日期与可定位到第零段的来源', async () => {
  get.mockResolvedValueOnce({ items: [moment, doc, { ...moment, id: 'm3', kind: 'echo' },
    { ...moment, id: 'm4', kind: 'highlight', turn: null }] });
  await mount();
  expect(get).toHaveBeenCalledWith('/moments', expect.objectContaining({ params: { workspaceId: 'ws' }, signal: expect.any(AbortSignal) }));
  expect(output()).toContain('窗下拾光');
  expect(output()).toContain('moment-illustration');
  expect(output()).toContain(moment.quote);
  expect(output()).toContain(moment.body);
  expect(tree.root.findByType('time').props.dateTime).toBe(moment.sourceAt);
  expect(link()).toBe('/meeting/m1/c?tab=transcript&turn=0');
  await page();
  expect(output()).toContain('寄往日后');
  expect(link()).toBe('/kb/nodes/d%2F2?kind=document');
  expect(tree.root.findAllByType('time')).toHaveLength(0);
  expect(output()).not.toContain(moment.createdAt);
  await page();
  expect(output()).toContain('江上回响');
  await page();
  expect(output()).toContain('落子留痕');
  expect(link()).toBe('/meeting/m1/c?tab=transcript');
  await page();
  expect(output()).toContain('窗下拾光');
  await page('上一张');
  expect(output()).toContain('落子留痕');
  expect(get).toHaveBeenCalledTimes(1);
});

it('只加载当前卡片的私有配图，切换时清除旧图，图片失败保留正文', async () => {
  get.mockResolvedValueOnce({ items: [{ ...moment, hasImage: true }, { ...doc, hasImage: true }] })
    .mockResolvedValueOnce({ image: { mimeType: 'image/png', data: 'aGVsbG8=' } })
    .mockRejectedValueOnce(new Error('不可读'));
  await mount();
  expect(get).toHaveBeenCalledTimes(2);
  expect(get.mock.calls[1][0]).toBe('/moments/m%2F1/image');
  expect(get.mock.calls[1][1].params).toEqual({ workspaceId: 'ws' });
  expect(tree.root.findByType('img').props.src).toBe('data:image/png;base64,aGVsbG8=');
  await page();
  expect(get.mock.calls[2][0]).toBe('/moments/m2/image');
  expect(tree.root.findAllByType('img')).toHaveLength(0);
  expect(output()).toContain('moment-illustration');
  expect(output()).toContain(doc.quote);
});

it('文档和会议请求带成对来源，丢弃其他来源的卡片，文档页直接打开原素材', async () => {
  get.mockResolvedValue({ items: [moment, doc, { ...moment, sourceId: 'other', quote: '无关' }] });
  await mount(<MomentDeck sourceType="meeting" sourceId="m1" />);
  expect(get.mock.calls[0][1].params).toEqual({ workspaceId: 'ws', sourceType: 'meeting', sourceId: 'm1' });
  expect(output()).toContain(moment.quote);
  expect(tree.root.findAllByType('button')).toHaveLength(0);
  await mount(<MomentDeck sourceType="document" sourceId="d/2" />);
  expect(get.mock.calls[1][1].params).toEqual({ workspaceId: 'ws', sourceType: 'document', sourceId: 'd/2' });
  expect(output()).toContain(doc.quote);
  expect(link()).toBe('/assets/d%2F2#moment=m2');
  expect(tree.root.findAllByType('button')).toHaveLength(0);
});

it('跨工作区和来源切换时立即清空，并忽略迟到的旧请求', async () => {
  let finish!: (response: unknown) => void;
  get.mockResolvedValueOnce({ items: [moment] })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ items: [doc] });
  await mount();
  expect(output()).toContain(moment.quote);
  auth.currentWorkspace.id = 'new-ws';
  await mount();
  expect(tree.toJSON()).toBeNull();
  await mount(<MomentDeck sourceType="document" sourceId="d/2" />);
  expect(get.mock.calls[1][1].params).toEqual({ workspaceId: 'new-ws' });
  expect(get.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => finish({ items: [moment] }));
  expect(output()).not.toContain(moment.quote);
  expect(output()).toContain(doc.quote);
});

it('没有工作区、来源 ID 为空、列表为空或失败时不留占位', async () => {
  auth.currentWorkspace.id = null;
  await mount();
  auth.currentWorkspace.id = 'ws';
  await mount(<MomentDeck sourceType="meeting" sourceId="" />);
  expect(get).not.toHaveBeenCalled();
  get.mockResolvedValueOnce({ items: [] }).mockRejectedValueOnce(new Error('失败'));
  await mount();
  expect(tree.toJSON()).toBeNull();
  await mount(<MomentDeck sourceType="meeting" sourceId="m1" />);
  expect(tree.toJSON()).toBeNull();
});

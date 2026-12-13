import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AssetDetail } from './AssetDetail';

const { get, asset, auth } = vi.hoisted(() => ({
  get: vi.fn(), asset: vi.fn(), auth: { user: { id: 'reader' }, currentWorkspace: { id: 'one' } },
}));
vi.mock('../api/client', () => ({ default: { get }, assetsApi: { getById: asset } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../components/AssetAIAnalysis', () => ({ AssetAIAnalysis: () => null }));

const quote = '明年春天，我们再读一遍。';
const text = '扉页\n\n' + quote + '\n落款';
const item = { id: 'card', sourceType: 'document', sourceId: 'document', sourceTitle: '手记',
  title: '下个春天', kind: 'letter', body: '给未来的一封信。', quote, hasImage: false };
const doc = { id: 'document', content_type: 'txt', title: '手记', content: text };
const scroll = vi.fn();
let tree: ReactTestRenderer;
const marks = () => tree.root.findAllByType('mark');
const body = () => tree.root.findByType('pre').children.map(piece =>
  typeof piece === 'string' ? piece : piece.children.join('')).join('');

async function mount(url = '/assets/document#moment=card') {
  const view = <MemoryRouter initialEntries={[url]}><Routes>
    <Route path="/assets/:id" element={<AssetDetail />} />
  </Routes></MemoryRouter>;
  await act(async () => {
    if (tree) tree.update(view);
    else tree = create(view, { createNodeMock: ({ type }) => type === 'mark' ? { scrollIntoView: scroll } : null });
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  auth.currentWorkspace.id = 'one';
  asset.mockResolvedValue(doc);
  get.mockResolvedValue({ items: [item] });
});
afterEach(() => {
  if (tree) act(() => tree.unmount());
  tree = undefined!;
});

it('锚点仅传时刻 ID，按当前工作区和原文核对，引文位于原文内且文字完整', async () => {
  await mount();
  expect(get).toHaveBeenCalledTimes(1);
  expect(get.mock.calls[0][1].params).toEqual({ sourceType: 'document', sourceId: 'document', workspaceId: 'one' });
  expect(marks()[0].children).toEqual([quote]);
  expect(scroll).toHaveBeenCalledWith({ block: 'center' });
  expect(body()).toBe(text);
  expect(tree.root.findAllByType('a').some(link => link.props.href.startsWith('/assets/'))).toBe(false);
});

it('直接阅读时不自动滚动，可从原文下方的时刻定位原句', async () => {
  await mount('/assets/document');
  expect(scroll).not.toHaveBeenCalled();
  const button = tree.root.findAllByType('button').find(node => node.children.includes('定位原句'));
  expect(button).toBeDefined();
  await act(async () => button!.props.onClick());
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(body()).toBe(text);
});

it('按锚点直接展示对应卡片，不先加载第一张无关配图', async () => {
  get.mockResolvedValueOnce({ items: [{ ...item, id: 'other', quote: '扉页', hasImage: true }, item] });
  await mount();
  expect(marks()[0].children).toEqual([quote]);
  expect(get).toHaveBeenCalledTimes(1);
});

it.each(['重复', '改过', '未授权', '不可用', '错锚点'])('%s 时不猜定位，也不改原文', async scenario => {
  const content = scenario === '重复' ? text + quote : text;
  asset.mockResolvedValue({ ...doc, content });
  if (scenario === '改过') get.mockResolvedValue({ items: [{ ...item, quote: '来源已变化' }] });
  if (scenario === '未授权') get.mockResolvedValue({ items: [] });
  if (scenario === '不可用') get.mockRejectedValue(new Error('不可访问'));
  await mount('/assets/document#moment=' + (scenario === '错锚点' ? 'other' : 'card'));
  expect(scroll).not.toHaveBeenCalled();
  expect(marks()).toHaveLength(0);
  expect(body()).toBe(content);
  if (scenario !== '重复' && scenario !== '错锚点') expect(JSON.stringify(tree.toJSON())).not.toContain(item.title);
});

it.each([{ source_kind: 'meeting' }, { asset_type: 'transcript' }, { metadata: { meeting_kind: 'interview' } },
  { content_type: 'image/png' }, { content: '' }])('非文档素材不读取时刻 %o', async fields => {
  asset.mockResolvedValue({ ...doc, ...fields });
  await mount();
  expect(get).not.toHaveBeenCalled();
});

it('工作区切换时同步移除原素材、时刻与定位，重新核对可见性', async () => {
  await mount();
  expect(marks()).toHaveLength(1);
  auth.currentWorkspace.id = 'two';
  asset.mockRejectedValue(new Error('不可访问'));
  await mount();
  expect(tree.root.findAllByType('pre')).toHaveLength(0);
  expect(JSON.stringify(tree.toJSON())).not.toContain(item.title);
  expect(get).toHaveBeenCalledTimes(1);
});

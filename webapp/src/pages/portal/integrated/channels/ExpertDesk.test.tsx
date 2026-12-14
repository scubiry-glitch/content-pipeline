import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { ExpertDesk, type Discussion } from './ExpertDesk';

const { get, patch } = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock('../../../../api/client', () => ({ default: { get, patch } }));
vi.mock('./DirectoryFeeds', async orig => ({ ...await orig<object>(), ExpertBody: () => <p>名录内容</p> }));

const item = (id: string, extra: Partial<Discussion> = {}): Discussion => ({
  id, topic: '报价还没到，要不要先批预算？' + id, createdAt: '2026-12-10T02:00:00.000Z', review: null, reviewedAt: null,
  participants: [{ expertId: 'E1', expertName: '甲', position: '先定上限' }, { expertId: 'E2', expertName: '乙', position: '等报价' }],
  consensus: ['签约等正式报价'], disagreements: ['要不要先批上限'], finalVerdict: '先问财务能否保留额度。',
  challenges: [{ from: '甲', to: '乙', content: '运费没算进去' }], ...extra,
});
let tree: ReactTestRenderer;
async function mount(path = '/home-preview/experts') {
  await act(async () => { tree = create(<MemoryRouter initialEntries={[path]}><ExpertDesk workspaceId="w" /></MemoryRouter>); });
}
const text = () => JSON.stringify(tree.toJSON());
type Node = ReactTestRenderer['root'];
const textOf = (n: Node | string): string => typeof n === 'string' ? n : n.children.map(textOf).join('');
const button = (label: string) => tree.root.findAllByType('button').find(n => textOf(n).includes(label))!;
const press = (label: string) => act(async () => { button(label).props.onClick(); });
beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { if (tree) act(() => tree.unmount()); });

it('研讨默认展开第一项，议题与分歧两种看法切换，反方质疑按需展开', async () => {
  get.mockResolvedValue({ status: 'success', data: [item('a'), item('b', { review: 5 })] });
  await mount();
  expect(get).toHaveBeenCalledWith('/expert-library/discussions', expect.objectContaining({ params: { limit: 20 } }));
  expect(text()).toContain('2');
  expect(text()).toContain('先定上限');
  expect(text()).not.toContain('要不要先批上限');
  await press('分歧');
  expect(text()).toContain('要不要先批上限');
  expect(text()).not.toContain('运费没算进去');
  await press('反方质疑');
  expect(text()).toContain('运费没算进去');
  expect(tree.root.findAllByType('a').map(a => a.props.href)).toContain('/expert-debate/a');
});

it('没有分歧内容时分歧看法不可选，没有研讨时引导发起', async () => {
  get.mockResolvedValue({ status: 'success', data: [item('a', { disagreements: [], challenges: [] })] });
  await mount();
  expect(button('分歧').props.disabled).toBe(true);
  act(() => tree.unmount());
  get.mockResolvedValue({ status: 'success', data: [] });
  await mount();
  expect(text()).toContain('还没有本工作区的研讨');
});

it('判断回看先列未回看项，保存后显示结论，失败可重试', async () => {
  get.mockResolvedValue({ status: 'success', data: [item('old', { review: 3, reviewedAt: '2026-12-12T00:00:00.000Z' }), item('new')] });
  patch.mockRejectedValueOnce(Error()).mockResolvedValueOnce({ status: 'success', data: { review: 1, reviewedAt: '2026-12-14T00:00:00.000Z' } });
  await mount('/home-preview/experts?tab=review');
  expect(text().indexOf('先批预算？new')).toBeLessThan(text().indexOf('先批预算？old'));
  expect(text()).toContain('反事实');
  await press('不成立');
  expect(text()).toContain('没有保存成功');
  await press('不成立');
  expect(patch).toHaveBeenLastCalledWith('/expert-library/discussions/new/review', { score: 1 });
  expect(text()).not.toContain('没有保存成功');
  expect(text()).toContain('结论都已回看');
});

it('名录标签沿用按议题找顾问，读取失败时研讨可重试', async () => {
  get.mockRejectedValueOnce(Error()).mockResolvedValueOnce({ status: 'success', data: [] });
  await mount('/home-preview/experts?tab=roster');
  expect(text()).toContain('名录内容');
  await press('研讨');
  expect(text()).toContain('暂时无法读取');
  await press('重试');
  expect(text()).toContain('还没有本工作区的研讨');
});

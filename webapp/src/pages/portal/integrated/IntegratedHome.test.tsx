import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import IntegratedHome from './IntegratedHome';

const { load, save, reload, auth, get } = vi.hoisted(() => ({
  load: vi.fn(), save: vi.fn(), reload: vi.fn(), get: vi.fn(),
  auth: { user: { id: 'me', name: '测试' }, currentWorkspace: { id: 'workspace-a' as string | null }, refresh: vi.fn() },
}));
vi.mock('./useDeskFeed', () => ({ useDeskFeed: load }));
vi.mock('../../../api/client', () => ({ default: { get } }));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../../components/WorkspacePill', () => ({ WorkspacePill: () => null }));
vi.mock('../../../apps/ceo/planning/planningApi', () => ({ ceoPlanningApi: { saveItem: save } }));
vi.mock('./AskOnFocus', () => ({ default: () => <button>问这场会</button> }));
vi.mock('./ProfileEditor', () => ({ ProfileEditor: ({ name }: { name: string }) => <div>profile-editor:{name}</div> }));

const focus = { id: 'a', sourceKey: 'mn.commitment:1', title: '确认报价', basisVersion: 'v1',
  category: 'due_soon_commitment', priority: 'P1', rationale: '期限提前', actionHint: '向负责人核实',
  dependencies: [{ id: '1', type: 'mn.commitment', label: '采购会', meetingId: 'm1' }] };
const plan = {
  generatedAt: '2026-12-09T01:20:00Z', dailyFocus: [focus,{ ...focus, id: 'b', sourceKey: 'other', title: '核对发布范围' }],
  agenda: [{ sourceKey: 'manual:x', title: '复核进度', state: 'planned', basisVersion: 'v2', revision: 'r1' }],
  weeklyReview: { headline: '本周总结', decisionChanges: [], falsifiedAssumptions: [], attentionSummary: [],
    commitmentScorecard: { total: 15, done: 2, slipped: 1 }, nextWeekFocus: [] },
};
const data = { plan, loading: false, failed: [], reload, signals: [
  { source: 'document', title: '采购指引', key: 'doc', href: '/kb/nodes/d?kind=document', date: '2026-12-08' },
], relations: [{ id: '1', status: 'proposed', srcText: '需求发生变化', dstText: '发布日期不变', meetingId: 'source', turn: 17 }],
stats: { commitments: { overdue: 2, dueThisWeek: 3 }, openQuestions: { longUnresolved: 1 }, newJudgments: { total: 4 } } };
let tree: ReactTestRenderer;
function mount(url = '/') {
  act(() => { tree = create(<MemoryRouter initialEntries={[url]}><IntegratedHome /></MemoryRouter>); });
}
const links = () => tree.root.findAllByType('a').map(a => a.props.href);
const content = () => JSON.stringify(tree.toJSON());
function click(label: string) {
  const button = tree.root.findAllByType('button').find(b => b.children.some(c => typeof c === 'string' && c.includes(label)));
  if (!button) throw Error('找不到按钮 ' + label);
  return act(async () => { await button.props.onClick(); });
}
beforeEach(() => {
  vi.clearAllMocks();
  auth.currentWorkspace.id='workspace-a';
  get.mockResolvedValue({ items: [] });
  load.mockReturnValue(data);
});
afterEach(() => { if (tree) act(() => tree.unmount()); });
it('汇合当前工作区的规划、跨会待核实、原话、文档与真实频道链接', () => {
  mount();
  expect(load).toHaveBeenCalledWith('workspace-a');
  expect(links()).toEqual(expect.arrayContaining(['/', '/home-preview/meetings', '/home-preview/knowledge',
    '/home-preview/ceo', '/home-preview/experts', '/home-preview/studio', '/home-preview/moments',
    '/kb/nodes/d?kind=document', '/meeting/source/c?tab=transcript&turn=17', '/meeting/today?followUp=due']));
  expect(content()).toContain('需求发生变化');
  expect(content()).toContain('确认报价');
  expect(save).not.toHaveBeenCalled();
});
it('选择另一焦点按其来源和版本纳入本周，成功后重读', async () => {
  mount();
  await click('核对发布范围');
  await click('纳入本周');
  expect(save).toHaveBeenCalledWith('other', expect.objectContaining({ state:'planned', basisVersion:'v1' }), 'workspace-a');
  expect(reload).toHaveBeenCalledTimes(1);
});
it('本周的办结复用既有规划项，不改承诺状态，失败时保留原安排', async () => {
  save.mockRejectedValueOnce(new Error('安排已有更新'));
  mount('/?tab=week');
  await click('办结');
  expect(save).toHaveBeenCalledWith('manual:x', expect.objectContaining({ state:'done', revision:'r1' }), 'workspace-a');
  expect(content()).toContain('安排已有更新');
  expect(content()).toContain('复核进度');
  expect(reload).not.toHaveBeenCalled();
});
it('可在今天和复盘间切换，保留本周复盘和承诺兑现信息', async () => {
  mount();
  await click('复盘');
  expect(content()).toContain('本周总结');
  expect(content()).toContain('已兑现');
  await click('今天');
  expect(content()).toContain('确认报价');
});
it('部分读取失败时保留已取回的输入来源，允许重试，不能伪装成零待办', async () => {
  load.mockReturnValue({ ...data, plan: null, failed: ['规划'] });
  mount();
  expect(content()).toContain('采购指引');
  expect(content()).not.toContain('今天没有');
  await click('重试');
  expect(reload).toHaveBeenCalled();
});
it('无工作区时不请求规划，显示工作区入口', () => {
  auth.currentWorkspace.id=null;
  mount();
  expect(load).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
  expect(content()).not.toContain('确认报价');
  expect(links()).toContain('/settings/workspaces');
});

it('问候里的名字可点开，编辑昵称与花名册人物', () => {
  mount();
  expect(content()).not.toContain('profile-editor');
  expect(tree.root.findAllByProps({ className: 'desk-hero is-editing' })).toHaveLength(0);
  click('测试');
  expect(content()).toContain('profile-editor:');
  // hero 自成层叠上下文，编辑时必须整体抬到后续内容之上，否则浮层会被下方卡片盖住
  expect(tree.root.findAllByProps({ className: 'desk-hero is-editing' })).toHaveLength(1);
});

it('时刻在跨会变化与近期资料之间，读取工作区内的时刻', async () => {
  get.mockResolvedValueOnce({ items: [{ id: 'one', kind: 'echo', sourceType: 'meeting', sourceId: 'a',
    title: '一张手稿', quote: '请把这张手稿留下来。', turn: 2 }] });
  await act(async () => { mount(); });
  expect(get).toHaveBeenCalledWith('/moments', expect.objectContaining({ params: { workspaceId: 'workspace-a' } }));
  const page = content();
  expect(page.indexOf('江上回响')).toBeGreaterThan(page.indexOf('新发生的变化'));
  expect(page.indexOf('江上回响')).toBeLessThan(page.indexOf('近期会议与资料'));
  expect(links()).toContain('/meeting/a/c?tab=transcript&turn=2');
});


it('最近列表先选频道再取六条，混排没有展示的文档也可以找到', async () => {
  const entries = Array.from({ length: 6 }, (_, i) =>
    ({ source: 'meeting', title: '进展会' + i, key: 'meeting:' + i, href: '/meeting/' + i + '/a' }));
  load.mockReturnValue({ ...data, signals: [...entries, ...data.signals] });
  mount();
  expect(content()).not.toContain('采购指引');
  await click('文档');
  expect(content()).toContain('采购指引');
  expect(content()).not.toContain('进展会0');
});

it('跨会变化同时展示待核实和已生效的记录，原话可追溯到第零段', () => {
  const change = data.relations[0];
  load.mockReturnValue({ ...data, relations: [change, { ...change, id: '2' },
    { ...change, id: '3', status: 'active', srcText: '交付范围已确认', turn: 0 }] });
  mount();
  expect(content()).toContain('待复核');
  expect(content()).toContain('已生效');
  expect(content()).toContain('交付范围已确认');
  expect(links()).toContain('/meeting/source/c?tab=transcript&turn=0');
});

it('首页先呈现头图再呈现五个主导航项，工坊仍可从题签进入', () => {
  mount();
  const wrap = tree.root.findByProps({ className: 'desk-wrap' });
  expect(wrap.findByType('h1')).toBeTruthy();
  expect(content().indexOf('desk-hero')).toBeLessThan(content().indexOf('desk-header'));
  const nav = wrap.findByProps({ 'aria-label': '频道' });
  expect(nav.findAllByType('a').map(a => a.props.href)).toEqual([
    '/', '/home-preview/meetings', '/home-preview/knowledge', '/home-preview/ceo', '/home-preview/experts',
  ]);
  expect(links()).toContain('/home-preview/studio');
});

it('题头保留通往原首页 /v2 的入口', () => {
  mount();
  expect(links()).toContain('/v2');
});

it('五幅题签集中在今日重点和待跟进之后，保留常驻的全部信笺入口', () => {
  mount();
  const bands = tree.root.findByProps({ 'aria-label': '频道题签' }).findAllByType('a');
  const html = content();
  expect(html.indexOf('频道题签')).toBeGreaterThan(html.indexOf('今日重点'));
  expect(html.indexOf('频道题签')).toBeGreaterThan(html.indexOf('待跟进'));
  expect(html.indexOf('频道题签')).toBeLessThan(html.indexOf('新发生的变化'));
  expect(bands.map(b => b.props.href).sort()).toEqual(['ceo','experts','knowledge','meetings','studio'].map(key=>'/home-preview/' + key));
  expect(bands.every(b=>b.findByType('img').props.src)).toBe(true);
  expect(content()).toContain('全部信笺');
});

it('重点很多时首屏保留前三项，可展开选择其余重点', async () => {
  const dailyFocus = Array.from({ length: 8 }, (_, i) => ({
    ...focus, id: String(i), sourceKey: 'source-' + i, title: '事项' + (i + 1),
  }));
  load.mockReturnValue({ ...data, plan: { ...plan, dailyFocus } });
  mount();
  expect(content()).toContain('事项3');
  expect(content()).not.toContain('事项4');
  await click('展开其余');
  await click('事项8');
  await click('收起其余');
  expect(tree.root.findByType('h3').children).toContain('事项8');
  expect(content()).toContain('事项1');
});

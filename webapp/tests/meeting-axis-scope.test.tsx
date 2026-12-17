import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, createRoutesFromElements, matchRoutes, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { meetingRoutes } from '../src/apps/meeting/routes';
import { meetingNav, meetingDestination } from '../src/apps/meeting/navigation';
import { WorkspaceScreen } from '../src/shared/WorkspaceScreen';
import { MeetingScopeProvider, useMeetingScope } from '../src/prototype/meeting/_scopeContext';
import { AxisKnowledge } from '../src/prototype/meeting/AxisKnowledge';
import { AxisPeople } from '../src/prototype/meeting/AxisPeople';
import { AxisProjects } from '../src/prototype/meeting/AxisProjects';
import { LongitudinalView } from '../src/prototype/meeting/LongitudinalView';
import { GenerationCenter } from '../src/prototype/meeting/GenerationCenter';

const ids = [1, 2, 3].map(n => '00000000-0000-4000-8000-00000000000' + n);
const api = vi.hoisted(() => ({
  listScopeJudgments: vi.fn(async () => ({ items: [] })),
  listScopePeople: vi.fn(async () => ({ items: [{ id: 'p1', canonical_name: '小林' }] })),
  listScopes: vi.fn(), listScopeAssumptions: vi.fn().mockResolvedValue({ items: [] }), listScopeCommitments: vi.fn(), getLongitudinal: vi.fn(), listScopeRisks: vi.fn(), listScopeOpenQuestions: vi.fn(async () => ({items:[]})),
  listScopeMeetings: vi.fn(async () => ({ meetingIds: [] })), getMeetingAxes: vi.fn(async () => ({})),
  getCrossAxisCluesByScope: vi.fn().mockResolvedValue({ items: [] }), listVersions: vi.fn(async () => ({ items: [] })),
  listRuns: vi.fn(async () => ({ items: [] })), listMeetings: vi.fn(async () => ({ items: [] })),
  diffVersionsStructured: vi.fn(async () => null), getRun: vi.fn(),
}));
const auth = vi.hoisted(() => ({ currentWorkspace: { id: 'ws-a' } }));
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => auth }));
const getScopeTopics = vi.hoisted(() => vi.fn(async () => ({ topics: [], meta: { display_state: 'empty' } })));
const getLedger = vi.hoisted(() => vi.fn());
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: api }));
vi.mock('../src/apps/meeting/v1Api', () => ({ meetingV1Api: { getLedger, getScopeTopics } }));
vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => ({ workspaceId: 'w' }) }));

let root: ReactTestRenderer;
let scope: ReturnType<typeof useMeetingScope>;
let location: ReturnType<typeof useLocation>;
let search: string;
let go: ReturnType<typeof useNavigate>;
function Probe() {
  scope = useMeetingScope();
  location = useLocation();
  search = location.search;
  go = useNavigate();
  return null;
}
async function render(path: string, view?: React.ReactNode) {
  await act(async () => {
    root = create(<MemoryRouter initialEntries={[path]}>
      <MeetingScopeProvider><Probe />{view}</MeetingScopeProvider>
    </MemoryRouter>);
  });
}
const text = () => JSON.stringify(root.toJSON());
beforeEach(() => {
  vi.clearAllMocks();
  auth.currentWorkspace = { id: 'ws-a' };
  api.listScopes.mockImplementation(async ({ kind } = {}) => ({ items: kind === 'project'
    ? [{ id: ids[0], name: '项目甲' }, { id: ids[1], name: '项目乙' }] : [] }));
  api.listScopeCommitments.mockResolvedValue({ items: [{ id: 'a', text: '核实日期', meeting_id: ids[0], state: 'done' }] });
  api.listScopeRisks.mockResolvedValue({ items: [{ id: 'r', severity: 'high', text: '核实预算', trend: 'flat' }] });
  api.getLongitudinal.mockResolvedValue(null);
  getLedger.mockResolvedValue({ items: [{ id: 'l', text: '全库事项', meeting_id: ids[1] }],
    meta: { source: 'staged', display_state: 'ok', proposed_relation_count: 0 } });
});
afterEach(() => act(() => root?.unmount()));

it('在全库用工作区账本，绝不隐式选择首个项目', async () => {
  await render('/meeting/axes/people?tab=commitments', <AxisPeople />);
  expect(scope.effectiveScopeId).toBe('');
  expect(search).not.toContain('scopeId');
  expect(api.listScopeCommitments).not.toHaveBeenCalled();
  expect(text()).toContain('全库事项');
  expect(text()).toContain('/meeting/' + ids[1] + '/a');
  expect(text()).not.toContain('76%');
});

it('直达项目、更换项目及切回全库时 URL、标题和数据同步', async () => {
  await render('/meeting/axes/people?tab=commitments&scopeId=' + ids[1] + '&meetingId=' + ids[2] + '&version=v1', <AxisPeople />);
  expect(scope.label).toBe('项目乙');
  expect(api.listScopeCommitments).toHaveBeenLastCalledWith(ids[1]);
  expect(text()).not.toContain('76%');
  await act(async () => scope.setInstance('project', ids[0]));
  expect(new URLSearchParams(search).get('scopeId')).toBe(ids[0]);
  expect(search).not.toMatch(/meetingId|version/);
  expect(api.listScopeCommitments).toHaveBeenLastCalledWith(ids[0]);
  await act(async () => scope.setKind('all'));
  expect(search).toBe('?tab=commitments');
  expect(scope.effectiveScopeId).toBe('');
  expect(text()).not.toContain('核实日期');
});

it('已失效的项目链接不会查询其他项目或默默回到全库', async () => {
  await render('/meeting/axes/people?tab=commitments&scopeId=' + ids[2], <AxisPeople />);
  expect(api.listScopeCommitments).not.toHaveBeenCalled();
  expect(getLedger).not.toHaveBeenCalled();
  expect(text()).toContain('范围不可用');
});

it('项目风险仅显示实际条目和已知指标', async () => {
  await render('/meeting/axes/projects?tab=risks&scopeId=' + ids[1], <AxisProjects />);
  expect(text()).toContain('核实预算');
  expect(text()).not.toMatch(/PRJ-INFRA|3 个孤儿|R-01|收益尚未/);
});

it('纵向视图没有范围时提供选择，退役健康度，读取失败不显示样例决策树', async () => {
  await render('/meeting/longitudinal?tab=health', <LongitudinalView />);
  expect(api.getLongitudinal).not.toHaveBeenCalled();
  expect(text()).toContain('项目乙');
  expect(text()).not.toContain('健康度');
  api.getLongitudinal.mockRejectedValueOnce(new Error('offline'));
  await act(async () => go('/meeting/longitudinal?tab=tree&scopeId=' + ids[1]));
  expect(text()).not.toContain('AI 基础设施');
  expect(text()).toContain('决策树读取失败');
});

it('历史版本未返回数据时不展示假对比、不触发虚构版本请求', async () => {
  await render('/meeting/generation-center?tab=versions&scopeId=' + ids[1], <GenerationCenter />);
  expect(api.listVersions).toHaveBeenLastCalledWith('project', 'people', ids[1]);
  expect(api.diffVersionsStructured).not.toHaveBeenCalled();
  expect(text()).not.toMatch(/v14|v13|Wei Tan|未上线/);
});

it('按运行编号直达任务，支持切回队列及前进后退', async () => {
  api.getRun.mockResolvedValue({ id: ids[2], state: 'running', progressPct: 42, scope: { kind: 'meeting', id: ids[1] } });
  await render('/meeting/generation-center?run=' + ids[2], <GenerationCenter />);
  expect(api.getRun).toHaveBeenCalledWith(ids[2]);
  expect(text()).toContain('42');
  expect(text()).not.toContain('暂停');
  await act(async () => go('/meeting/generation-center?tab=versions'));
  expect(text()).toContain('版本列表');
});

it.each([
  ['provenance', 'decisions'], ['assumptions', 'assumptions'], ['questions', 'questions'], ['risks', 'risks'],
])('全库页签 %s 使用对应工作区账本', async (tab, kind) => {
  if (tab === 'assumptions') await render('/meeting/axes/knowledge?tab=assumptions', <AxisKnowledge />);
  else await render('/meeting/axes/projects?tab=' + tab, <AxisProjects />);
  expect(getLedger).toHaveBeenCalledWith(kind, { limit: 500 });
  expect(text()).toContain('全库事项');
  expect(api.listScopeRisks).not.toHaveBeenCalled();
});

it('比较两个真实版本时按照早到晚提交版本主键并解析嵌套差异', async () => {
  api.listVersions.mockResolvedValueOnce({ items: [
    { id: ids[0], versionLabel: '版本乙', createdAt: '2026-03-18' },
    { id: ids[1], versionLabel: '版本甲', createdAt: '2026-03-16' },
  ] } as any);
  api.diffVersionsStructured.mockResolvedValueOnce({ diff: { added: ['people/commitments/123'], removed: [], changed: [] } } as any);
  await render('/meeting/generation-center?tab=versions&scopeId=' + ids[1], <GenerationCenter />);
  expect(api.diffVersionsStructured).toHaveBeenCalledWith(ids[1], ids[0]);
  expect(text()).toContain('版本乙');
  expect(text()).toContain('people/commitments/123');
  expect(text()).not.toContain('Wei Tan');
});

it('范围数据加载失败不显示假结论和空记录', async () => {
  api.listScopeRisks.mockRejectedValueOnce(new Error('offline'));
  await render('/meeting/axes/projects?tab=risks&scopeId=' + ids[1], <AxisProjects />);
  expect(text()).toContain('读取失败');
  expect(text()).not.toContain('R-01');
});

it('从项目链接直接跳到未指定范围的账本时使用全库，后退还原项目', async () => {
  await render('/meeting/axes/projects?tab=risks&scopeId=' + ids[0], <AxisProjects />);
  await act(async () => go('/meeting/axes/projects?tab=risks'));
  expect(text()).toContain('全库事项');
  expect(scope.effectiveScopeId).toBe('');
  await act(async () => go(-1));
  expect(scope.effectiveScopeId).toBe(ids[0]);
  expect(text()).toContain('核实预算');
});

it('全库判断页只读工作区账本，不逐场收集聚合数据', async () => {
  await render('/meeting/axes/knowledge?tab=cognition', <AxisKnowledge />);
  expect(getLedger).toHaveBeenCalledWith('judgments', { limit: 500 });
  expect(api.getMeetingAxes).not.toHaveBeenCalled();
  expect(text()).toContain('全库事项');
});

it('人物信念轨迹使用纵向视图同一份记录', async () => {
  api.getLongitudinal.mockResolvedValueOnce([{ person_id: 'p1', topic_id: '库存复核', points: [
    { value: 0.6, meeting_id: ids[0], date: '2026-01-01' }, { value: 0.3, meeting_id: ids[1], date: '2026-01-05' },
  ] }]);
  await render('/meeting/axes/people?tab=belief&scopeId=' + ids[1], <AxisPeople />);
  expect(text()).toContain('库存复核');
  expect(text()).toContain('小林');
  expect(text()).not.toContain('mn_belief');
});

const tabIds = () => root.root.findAllByType('button').map(b => b.props['data-tab-id']).filter(Boolean);

it('人物轴把承诺与角色、发言并列，管理入口独立', async () => {
  await render('/meeting/axes/people?tab=commitments&scopeId=' + ids[1], <AxisPeople />);
  expect(tabIds()).toEqual(['commitments','trajectory','speech','silence','belief','formation','blind_spots']);
  expect(text()).toContain('人物轴');
  expect(text()).not.toMatch(/执行账本|人物管理|决策溯源/);
  await act(async () => go('/meeting/axes/people?tab=manage'));
  expect(text()).toContain('分组人物管理');
  expect(tabIds()).toHaveLength(0);
  expect(text()).not.toContain('承诺与兑现');
});

it('项目轴集中决策、问题、风险与责任，切换页签时保留范围', async () => {
  await render('/meeting/axes/projects?tab=questions&scopeId=' + ids[1], <AxisProjects />);
  expect(tabIds()).toEqual(['provenance','questions','risks','responsibility','stakeholders']);
  expect(text()).toContain('项目轴');
  expect(text()).not.toContain('执行账本');
  await act(async () => root.root.findByProps({ 'data-tab-id': 'risks' }).props.onClick());
  expect(new URLSearchParams(search).get('tab')).toBe('risks');
  expect(new URLSearchParams(search).get('scopeId')).toBe(ids[1]);
  expect(api.listScopeRisks).toHaveBeenCalledWith(ids[1]);
});

it('知识轴内的假设仍查询和重算原数据，历史记录对应项目轴', async () => {
  await render('/meeting/axes/knowledge?tab=assumptions&scopeId=' + ids[1], <AxisKnowledge />);
  expect(tabIds().slice(0, 2)).toEqual(['cognition','assumptions']);
  expect(text()).toContain('知识轴');
  expect(api.listScopeAssumptions).toHaveBeenCalledWith(ids[1]);
  expect(api.listVersions).toHaveBeenCalledWith('project', 'projects', ids[1], 2);
  expect(getLedger).toHaveBeenCalledWith('assumptions', { scopeId: ids[1], limit: 50 });
  expect(text()).toContain('tab=queue&axis=projects&scopeId=' + ids[1]);
});

it('跨会演变保留议题脉络的旧地址，切回决策树、前进后退保留项目', async () => {
  await render('/meeting/scopes?tab=topics&scopeId=' + ids[1], <LongitudinalView />);
  expect(tabIds()).toContain('topics');
  expect(root.root.findByProps({ 'data-tab-id': 'topics' }).props['aria-pressed']).toBe(true);
  await act(async () => root.root.findByProps({ 'data-tab-id': 'tree' }).props.onClick());
  expect(location.pathname).toBe('/meeting/longitudinal');
  expect(search).toContain('tab=tree');
  expect(scope.effectiveScopeId).toBe(ids[1]);
  await act(async () => go(-1));
  expect(root.root.findByProps({ 'data-tab-id': 'topics' }).props['aria-pressed']).toBe(true);
});

it('今天、会议库和复核等页面不预取范围，首次进入账本才读一次并跨页复用', async () => {
  await render('/meeting/today?scopeId=' + ids[0]);
  expect(scope.loading).toBe(false);
  expect(scope.effectiveScopeId).toBe('');
  for (const path of ['/meeting/library', '/meeting/new', '/meeting/review/relations']) {
    await act(async () => go(path));
  }
  expect(api.listScopes).not.toHaveBeenCalled();
  await act(async () => go('/meeting/axes/people?scopeId=' + ids[1]));
  expect(scope.label).toBe('项目乙');
  expect(api.listScopes.mock.calls.map(([params]) => params.kind)).toEqual(['project', 'client', 'topic']);
  await act(async () => go('/meeting/today'));
  expect(scope.effectiveScopeId).toBe('');
  await act(async () => go('/meeting/scopes?scopeId=' + ids[0]));
  expect(scope.label).toBe('项目甲');
  expect(api.listScopes).toHaveBeenCalledTimes(3);
});

it('切换工作区丢弃先前的范围目录及迟到的结果', async () => {
  let finish!: (value: unknown) => void;
  api.listScopes.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const view = () => <MemoryRouter initialEntries={['/meeting/axes/people?scopeId=' + ids[0]]}>
    <WorkspaceScreen><MeetingScopeProvider><Probe /></MeetingScopeProvider></WorkspaceScreen>
  </MemoryRouter>;
  await act(async () => { root = create(view()); });
  expect(scope.loading).toBe(true);
  auth.currentWorkspace = { id: 'ws-b' };
  api.listScopes.mockResolvedValue({ items: [] });
  await act(async () => { root.update(view()); });
  await act(async () => finish({ items: [{ id: ids[0], name: '先前的范围' }] }));
  expect(scope.unavailable).toBe(true);
  expect(scope.effectiveScopeId).toBe('');
  expect(api.listScopes).toHaveBeenCalledTimes(6);
});

it('范围请求失败时保留目标链接，重试成功后解析原选中的项目', async () => {
  api.listScopes.mockRejectedValueOnce(new Error('offline'));
  await render('/meeting/scopes?scopeId=' + ids[0]);
  expect(scope.failed).toBe(true);
  expect(scope.unavailable).toBe(true);
  expect(scope.effectiveScopeId).toBe('');
  await act(async () => scope.retry());
  expect(scope.failed).toBe(false);
  expect(scope.unavailable).toBe(false);
  expect(scope.effectiveScopeId).toBe(ids[0]);
  expect(scope.label).toBe('项目甲');
});

const pickerButton = () => root.root.findByProps({ 'aria-haspopup': 'dialog', 'data-scope-trigger': true });
const press = async (label: string) => {
  const button = root.root.findAllByType('button').find(b => b.props['aria-label'] === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.props.onClick());
};

it('范围胶囊按全库、项目、相关方和主题分组，浏览分类不改变当前范围或误选第一项', async () => {
  api.listScopes.mockImplementation(async ({ kind }) => ({ items: kind === 'client'
    ? [{ id: ids[2], name: '相关方甲', meetingCount: 8 }] : kind === 'project' ? [{ id: ids[0], name: '项目甲' }] : [] }));
  await render('/meeting/axes/people?tab=commitments', <AxisPeople />);
  expect(text()).toContain('LIBRARY');
  expect(text()).not.toContain('48 meetings');
  await act(async () => pickerButton().props.onClick());
  expect(text()).toContain('主题');
  await press('项目');
  expect(scope.effectiveScopeId).toBe('');
  expect(api.listScopeCommitments).not.toHaveBeenCalled();
  await press('相关方');
  await press('相关方甲');
  expect(scope.kindId).toBe('client');
  expect(scope.effectiveScopeId).toBe(ids[2]);
  expect(pickerButton().props['aria-expanded']).toBe(false);
  expect(text()).toContain('8 场会议');
  expect(text()).not.toContain('已入队');
  await act(async () => pickerButton().props.onClick());
  await press('全库');
  expect(search).toBe('?tab=commitments');
});

it('全库和有效分组可直接打开重算与生成中心，保留轴和范围且不需悬停', async () => {
  await render('/meeting/axes/projects?tab=risks', <AxisProjects />);
  const links = () => root.root.findAllByType('a').filter(a => a.props['aria-label'] === '生成中心');
  const regen = () => root.root.findAllByType('button').filter(b => b.props['aria-label'] === '重算');
  expect(links()).toHaveLength(1);
  expect(links()[0].props.href).toBe('/meeting/generation-center?tab=queue&axis=projects');
  expect(regen()).toHaveLength(1);
  await act(async () => scope.setInstance('project', ids[1]));
  expect(links()[0].props.href).toBe('/meeting/generation-center?tab=queue&axis=projects&scopeId=' + ids[1]);
  expect(regen()).toHaveLength(1);
  await act(async () => go('/meeting/axes/projects?tab=risks&scopeId=' + ids[2]));
  expect(regen()).toHaveLength(0);
  expect(text()).toContain('范围不可用');
});

it('跨会演变提供队列入口，不提供不支持的重算', async () => {
  await render('/meeting/longitudinal?scopeId=' + ids[0], <LongitudinalView />);
  expect(text()).toContain('/meeting/generation-center?tab=queue&scopeId=' + ids[0]);
  expect(text()).not.toContain('"aria-label":"重算"');
});

it('今天页只在打开范围菜单时读目录，选项目打开已筛选的会议库', async () => {
  const { LibraryScopeShortcut } = await import('../src/prototype/meeting/AxisScopeControls');
  await render('/meeting/today', <LibraryScopeShortcut />);
  expect(api.listScopes).not.toHaveBeenCalled();
  await act(async () => pickerButton().props.onClick());
  expect(api.listScopes).toHaveBeenCalledTimes(3);
  await press('项目');
  await press('项目乙');
  expect(search).toBe('?scopeKind=project&scopeId=' + ids[1]);
  expect(api.listScopes).toHaveBeenCalledTimes(3);
});

it('旧项目假设链接保留查询参数、版本和锚点，替换为知识轴地址', async () => {
  const path = '/meeting/axes/projects';
  const query = '?tab=assumptions&scopeId=' + ids[1] + '&version=v2';
  const route = matchRoutes(createRoutesFromElements(meetingRoutes), path)?.at(-1)?.route;
  await render(path + query + '#source', <Routes>
    <Route path={path} element={route?.element} />
    <Route path="/meeting/axes/knowledge" element={<AxisKnowledge />} />
  </Routes>);
  expect(location.pathname).toBe('/meeting/axes/knowledge');
  expect(search).toBe(query);
  expect(location.hash).toBe('#source');
  expect(api.listScopeAssumptions).toHaveBeenCalledWith(ids[1]);
});

it('从会议库分组切入三轴沿用所选范围，目录只加载一次', async () => {
  await render('/meeting/library?scopeKind=project&scopeId=' + ids[1]);
  for (const id of ['projects', 'knowledge', 'people']) {
    expect(scope.effectiveScopeId).toBe(ids[1]);
    const target = meetingNav.find(item => item.id === id)!;
    await act(async () => go(meetingDestination(target.to, scope.effectiveScopeId)));
  }
  expect(scope.effectiveScopeId).toBe(ids[1]);
  expect(api.listScopes).toHaveBeenCalledTimes(3);
  await act(async () => go('/meeting/library?scopeKind=topic&scopeId=' + ids[1]));
  expect(scope.effectiveScopeId).toBe('');
});

it('跨轴线索中的旧项目假设定位到知识轴假设清单，保留分组', async () => {
  api.getCrossAxisCluesByScope.mockResolvedValueOnce({ items: [{
    label: '项目轴 · 假设清单', targetAxis: '项目', detail: '待核实', count: 1,
    anchor: { kind: 'assumptions', ids: ['a'] }, to: '/meeting/axes/projects',
  }] });
  await render('/meeting/axes/knowledge?tab=cognition&scopeId=' + ids[0], <AxisKnowledge />);
  const panel = root.root.findByProps({ title: '此轴与其他轴的跨维线索' });
  vi.stubGlobal('window', { innerWidth: 1200 });
  try {
    await act(async () => panel.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ bottom: 200 }) } }));
  } finally {
    vi.unstubAllGlobals();
  }
  const label = root.root.findAllByType('div').find(node => node.children.includes('知识轴 · 假设清单'));
  expect(label).toBeTruthy();
  await act(async () => label!.parent!.parent!.props.onClick());
  expect(location.pathname + search).toBe('/meeting/axes/knowledge?tab=assumptions&scopeId=' + ids[0]);
});

it('假设清单显示核实人、截止日、证据和来源，不用占位英文或内部编号代替姓名', async () => {
  api.listScopeAssumptions.mockResolvedValueOnce({ items: [{
    id: 'abc1', text: '下周可以验收', meeting_id: ids[2], verifier_name: '小林', verifier_person_id: ids[0],
    verification_state: 'verifying', evidence_grade: 'B', due_at: '2026-12-21', confidence: 0,
  }] });
  await render('/meeting/axes/knowledge?tab=assumptions&scopeId=' + ids[1], <AxisKnowledge />);
  expect(text()).toContain('小林');
  expect(text()).toContain('验证中');
  expect(text()).toContain('类比 / 案例');
  expect(text()).toContain('2026-12-21');
  expect(text()).toContain('0.00');
  expect(text()).toContain('/meeting/' + ids[2] + '/a');
  expect(text()).not.toMatch(/verifier 和 deadline|可验证的 bet/);
});

it('人物轴按当地截止日统计逾期，延期、已兑现、已取消保留原状态', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 14, 0, 10));
  try {
    const date = (day: number) => new Date(2026, 11, day, 23, 55).toISOString();
    const items = [
      ['on_track', 13], ['slipped', 16], ['at_risk', 14], ['cancelled', 10], ['done', 12],
    ].map(([state, day], i) => ({ id: String(i), text: '跟进事项 ' + i, state, due_at: date(Number(day)), meeting_id: ids[0] }));
    api.listScopeCommitments.mockResolvedValueOnce({ items });
    getLedger.mockResolvedValue({ items, meta: { display_state: 'ok' } });
    await render('/meeting/axes/people?tab=commitments&scopeId=' + ids[1], <AxisPeople />);
    expect(text()).toContain('承诺与兑现');
    expect(text()).not.toContain('承诺账本');
    expect(text()).toContain('已延期');
    expect(text().match(/逾期 1 天/g)).toHaveLength(1);
    expect(text()).toContain('2026-12-13');
    await act(async () => scope.setKind('all'));
    expect(text().match(/逾期 1 天/g)).toHaveLength(1);
    expect(text()).toContain('截止 2026-12-13');
    expect(text()).not.toMatch(/逾期 [24] 天/);
  } finally {
    vi.useRealTimers();
  }
});

it('G1 未选分组可从跨会演变进入全工作区，失效项目地址不回退到全库', async () => {
  await render('/meeting/scopes?tab=topics', <LongitudinalView />);
  expect(text()).toContain('查看所有可见会议的故事线');
  await act(async () => go('/meeting/scopes?tab=topics&view=execution&source=meeting&scopeId=missing'));
  expect(text()).not.toContain('故事线 · 执行跟踪');
});

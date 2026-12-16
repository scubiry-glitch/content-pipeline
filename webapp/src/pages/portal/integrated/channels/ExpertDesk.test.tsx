import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { ExpertDesk, type Desk, type Discussion } from './ExpertDesk';

const { get, patch } = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock('../../../../api/client', () => ({ default: { get, patch } }));
vi.mock('./DirectoryFeeds', async orig => ({ ...await orig<object>(), ExpertBody: () => <p>按议题找顾问</p> }));

const debate = (id: string, extra: Partial<Discussion> = {}): Discussion => ({
  id, topic: '报价还没到，要不要先批预算？' + id, createdAt: '2026-12-10T02:00:00.000Z', review: null, reviewedAt: null,
  participants: [{ expertId: 'E1', expertName: '甲', position: '先定上限' }, { expertId: 'bank-10', expertName: '一一', position: '等报价' }],
  consensus: ['签约等正式报价'], disagreements: ['要不要先批上限'], finalVerdict: '先问财务能否保留额度。',
  challenges: [{ from: '甲', to: '一一', content: '运费没算进去' }], ...extra,
});
const desk = (extra: Partial<Desk> = {}): Desk => ({
  backlog: { open_questions: 202, overdue_paths: 27, key_assumptions: 128 },
  meeting: [
    { kind: 'tension', title: '是否接受银联的合作/围标方案', detail: '一方认为也还行，一方明确拒绝', meta: '强度 0.90', meeting: '有奖发票推进会', lead: { id: 'bank-11', reason: '命中「围标」「银联」' } },
    { kind: 'risk', title: '跨部门数据对接难', detail: '严重度 high，尚无应对', meta: '', meeting: null, lead: null },
  ],
  asks: [{ kind: 'ask', title: '饭卡能不能做？', detail: '先算成本', meta: '', meeting: '代发汇报', meetingId: 'm1', lead: { id: 'bank-10', reason: '回答过此问' },
    answers: [{ name: '一一', simulated: false, text: '先算成本' }, { name: '老王', simulated: true, text: '先试点' }] }],
  daily: { date: '2026-12-13', insights: [{ kind: 'insight', title: '贴息收官', detail: '贴息 12 月 31 日收官，建议集中冲刺', meta: '', meeting: null, lead: { id: 'bank-10', reason: '日报负责人' } }], gaps: ['经营数据待核验'] },
  research: { date: '2026-12-13', candidates: 22, selected: 5, gaps: ['开门红 · 深挖未完成'], topics: [
    { tier: '前瞻', title: '社保基金可投 REITs', action: '1) 评估代销承接；2) 梳理货架', mechanism: '长期资金入市', counterClaim: '增量有限', lossIfWrong: '错过窗口', responsible: '财富条线', sides: [], lead: { id: 'e13-01', reason: '命中「社保」' } },
  ] },
  review: { paths: [{ rejectedPath: '返佣固定为单一数值', check: '若执行返佣高于 2.7%，说明两档上限未被尊重', due: '2026-06-25', meeting: '汽车分期对接' }], assumptions: [] },
  roster: [
    { id: 'bank-11', name: '琉', initials: '琉', title: '', domain: '银行经营', level: 'domain', quote: '先定义问题，再谈方案。', blind: '偏好问题定义先行', dims: ['问题定义质量'] },
    { id: 'bank-10', name: '一一', initials: '一', title: '', domain: '银行零售信贷', level: 'senior', quote: '', blind: '', dims: [] },
    { id: 'e13-01', name: '战略沙盘官', initials: 'Z', title: '', domain: '银行战略', level: 'domain', quote: '', blind: '', dims: [] },
  ],
  ...extra,
});
function serve(d: Desk | Error, debates: Discussion[] | Error = [debate('a'), debate('b', { review: 5 })]) {
  get.mockImplementation((path: string) => {
    const v = path.endsWith('/desk') ? d : debates;
    return v instanceof Error ? Promise.reject(v) : Promise.resolve({ status: 'success', data: v });
  });
}
let tree: ReactTestRenderer;
async function mount(path = '/home-preview/experts') {
  await act(async () => { tree = create(<MemoryRouter initialEntries={[path]}><ExpertDesk workspaceId="w" /></MemoryRouter>); });
}
type Node = ReactTestRenderer['root'];
const textOf = (n: Node | string): string => typeof n === 'string' ? n : n.children.map(textOf).join('');
const text = () => textOf(tree.root);
const links = () => tree.root.findAllByType('a').map(a => a.props.href);
const articleWith = (needle: string) => tree.root.findAll(n => n.type === 'article' && textOf(n).includes(needle))[0];
const pressIn = (needle: string, label: string) => act(async () => {
  articleWith(needle).findAllByType('button').find(n => textOf(n).includes(label))!.props.onClick();
});
const drawerPicks = () => tree.root.findByProps({ className: 'discuss-drawer' }).findAll(n => n.type === 'button' && n.props['aria-pressed'] === true)
  .map(n => textOf(n)).filter(t => !t.includes('加主理人归纳')).map(t => t.replace(/主理.*$/, ''));
const press = (label: string) => act(async () => { tree.root.findAllByType('button').find(n => textOf(n).includes(label))!.props.onClick(); });
beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { if (tree) act(() => tree.unmount()); });

it('研讨按来源列出会议与日报议题，每题一位主理，可带主理人发起研讨', async () => {
  serve(desk());
  await mount();
  expect(get.mock.calls.map(c => c[0]).sort()).toEqual(['/expert-library/desk', '/expert-library/discussions']);
  expect(text()).toContain('会议里有 202 个问题未决，27 条放弃的路径已过复查日，128 个支撑决策的前提还没验证。');
  expect(text()).toContain('琉主理命中「围标」「银联」');
  expect(text()).toContain('暂无对口顾问');
  expect(text()).toContain('一一主理日报负责人');
  expect(text()).toContain('经营数据待核验');
  expect(text()).toContain('来自会议追问');
  expect(text()).toContain('一一主理回答过此问');
  expect(text()).toContain('老王（模拟，非本人发言）：先试点');
  expect(links()).toContain('/meeting/m1');
  expect(text()).toContain('早先的辩论');
  await press('分歧');
  expect(text()).toContain('要不要先批上限');
});

function sse(frames: Array<[string, object]>) {
  const chunks = frames.map(([e, d]) => new TextEncoder().encode(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`));
  return { ok: true, body: { getReader: () => ({ read: async () => chunks.length ? { value: chunks.shift(), done: false } : { value: undefined, done: true } }) } };
}

it('日报议题就地研讨：主理人预选，逐位显示回答与归纳，结束后刷新研讨记录', async () => {
  serve(desk({ discussions: [] }));
  await mount();
  await pressIn('贴息收官', '请专家补充');
  expect(text()).toContain('研讨 · 对我行启示');
  expect(drawerPicks()).toEqual(['一一']);
  const fetchMock = vi.fn().mockResolvedValue(sse([
    ['discussion', { id: 'd1', rounds: 3 }],
    ['meta', { phase: 'respondent', round: 1, name: '一一', simulated: false }], ['content', { delta: '先冲刺' }], ['turn', { round: 1, ok: true }],
    ['meta', { phase: 'respondent', round: 3, name: '一一' }], ['content', { delta: '### 结论\n设上限冲刺' }], ['turn', { round: 3, ok: true }],
    ['done', { id: 'd1', state: 'done' }],
  ]));
  vi.stubGlobal('fetch', fetchMock);
  const calls = get.mock.calls.length;
  await press('开始研讨');
  const body = JSON.parse(fetchMock.mock.calls[0][1].body);
  expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/meeting-notes/discuss/stream');
  expect(body).toMatchObject({ topic: '贴息收官', lead: 'bank-10', rounds: 3, respondents: [{ kind: 'expert', expertId: 'bank-10' }],
    source: { kind: 'note', origin: '日报', title: '贴息收官' } });
  expect(text()).toContain('第一轮 · 各自判断');
  expect(text()).toContain('先冲刺');
  expect(text()).toContain('主理人归纳');
  expect(text()).toContain('设上限冲刺');
  expect(text()).toContain('研讨已完成');
  expect(get.mock.calls.slice(calls).map(c => c[0])).toContain('/expert-library/desk');
  vi.unstubAllGlobals();
});

it('研讨记录显示主理归纳，可展开各轮回答', async () => {
  serve(desk({ discussions: [{ id: 'd1', topic: '要不要冲刺', origin: '日报', meeting: null, meetingId: null, lead: 'bank-10',
    state: 'done', synthesis: '### 结论\n设上限冲刺', names: ['一一', '琉'], date: '2026-12-14' }] }));
  await mount();
  expect(text()).toContain('研讨记录');
  expect(text()).toContain('一一 主理归纳');
  expect(text()).toContain('早先的辩论');
  get.mockResolvedValueOnce({ discussion: {}, turns: [{ round: 2, respondent_name: '琉', simulated: false, answer: '上限要看额度' }] });
  await pressIn('要不要冲刺', '看各轮回答');
  expect(get).toHaveBeenLastCalledWith('/meeting-notes/discuss/d1');
  expect(text()).toContain('第二轮 · 交叉质疑');
  expect(text()).toContain('上限要看额度');
});

it('深度研究独立成页，先显示一句行动，展开看分歧与误判代价', async () => {
  serve(desk());
  await mount('/home-preview/experts?tab=research');
  expect(text()).toContain('22 个候选中选出 5 个');
  expect(text()).toContain('1) 评估代销承接；');
  expect(text()).toContain('增量有限');
  expect(text()).toContain('战略沙盘官主理');
  expect(text()).toContain('开门红 · 深挖未完成');
  act(() => tree.unmount());
  serve(desk({ research: null }));
  await mount('/home-preview/experts?tab=research');
  expect(text()).toContain('还没有深度研究选题');
});

it('判断回看列出过期的放弃路径与检验标准，专家研讨结论可保存', async () => {
  serve(desk());
  patch.mockResolvedValueOnce({ status: 'success', data: { review: 1, reviewedAt: '2026-12-14T00:00:00.000Z' } });
  await mount('/home-preview/experts?tab=review');
  expect(text()).toContain('当时放弃：返佣固定为单一数值');
  expect(text()).toContain('若执行返佣高于 2.7%');
  expect(text()).toContain('06·25 复查，已逾期');
  await press('不成立');
  expect(patch).toHaveBeenCalledWith('/expert-library/discussions/a/review', { score: 1 });
});

it('名录显示顾问头像、口头禅、盲点与参与次数，模拟角色单独标出', async () => {
  serve(desk());
  await mount('/home-preview/experts?tab=roster');
  expect(text()).toContain('先定义问题，再谈方案。');
  expect(text()).toContain('偏好问题定义先行');
  expect(text()).toContain('特级');
  expect(text()).toContain('参与 2 次研讨');
  expect(text()).toContain('按议题找顾问');
  expect(text()).toContain('甲模拟');
  await pressIn('先定义问题', '请他参与');
  expect(text()).toContain('背景材料');
  expect(drawerPicks()).toEqual(['琉']);
});

it('总览读取失败可重试', async () => {
  serve(Error('x'));
  await mount();
  expect(text()).toContain('暂时无法读取');
  serve(desk());
  await press('重试');
  expect(text()).toContain('来自会议');
});

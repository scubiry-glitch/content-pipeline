import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useDeskFeed, type DeskFeed } from './useDeskFeed';

const read = vi.hoisted(() => ({
  plan: vi.fn(), list: vi.fn(), stats: vi.fn(), documents: vi.fn(), relations: vi.fn(),
}));
vi.mock('../../../apps/ceo/planning/planningApi', () => ({ ceoPlanningApi: { getPlanning: read.plan } }));
vi.mock('../../../api/meetingNotes', () => ({ meetingNotesApi: { listMeetings: read.list, getTodayStats: read.stats } }));
vi.mock('../../../apps/knowledge/knowledgeApi', () => ({ knowledgeRequest: read.documents }));
vi.mock('../../../api/relationReview', async original => ({
  ...await original<object>(), relationReviewApi: { list: read.relations },
}));

const stats = {
  commitments: { total: 7, overdue: 1, dueThisWeek: 2 }, openQuestions: { total: 6, longUnresolved: 3 },
  newJudgments: { total: 4 }, previews: { overdue: [], due: [], unresolved: [], judgments: [] },
  meta: { display_state: 'ok' },
};
const plan = { memberHash: 'A', dailyFocus: [], agenda: [], weeklyReview: { commitmentScorecard: {} } };
const snapshots: DeskFeed[] = [];
let tree: ReactTestRenderer;
let feed: DeskFeed;

function Probe({ workspace, scope }: { workspace?: string; scope?: 'meetings' | 'knowledge' | 'ceo' }) {
  feed = useDeskFeed(workspace, scope);
  snapshots.push(feed);
  return null;
}

async function show(workspace?: string) {
  await act(async () => {
    const probe = <Probe workspace={workspace} />;
    if (tree) tree.update(probe);
    else tree = create(probe);
  });
}

beforeEach(() => {
  read.plan.mockResolvedValue(plan);
  read.stats.mockResolvedValue(stats);
  read.list.mockResolvedValue({ items: [{ id: 'm', title: '采购', occurred_at: '2025-01-02' }] });
  read.documents.mockResolvedValue({ data: { items: [{ id: 'd', title: '合同', at: '2025-01-03' }] } });
  read.relations.mockImplementation(async ({ status }) => ({
    items: [
      { id: status, status, layer: 'L2', workspaceId: 'A', rel: 'supersedes', evidence: [{ quote: '原文', turn: 2 }] },
      { id: 'other', status, layer: 'L2', workspaceId: 'B' },
      { id: 'same', status, layer: 'L1', workspaceId: 'A' },
    ],
  }));
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  snapshots.length = 0;
  vi.resetAllMocks();
});

it('缺少工作区时不请求，选定后混排会议和文档，仅保留所在工作区的跨会关系', async () => {
  await show();
  for (const request of Object.values(read)) expect(request).not.toHaveBeenCalled();
  expect(feed).toMatchObject({ loading: false, plan: null, signals: [], relations: [], stats: null });
  await show('A');
  expect(feed).toMatchObject({ plan, stats, loading: false, failed: [] });
  expect(read.plan).toHaveBeenCalledWith({ expectedWorkspaceId: 'A' });
  const docs = new URL(read.documents.mock.calls[0][0], 'https://example.test').searchParams;
  expect(docs.get('workspaceId')).toBe('A');
  expect(docs.get('limit')).toBe('200');
  expect(Date.parse(docs.get('to')) - Date.parse(docs.get('from'))).toBe(30 * 86_400_000);
  expect(feed.signals.map(x => x.href)).toEqual(['/kb/nodes/d?kind=document', '/meeting/m/a']);
  expect(feed.relations.map(x => x.id)).toEqual(['proposed', 'active']);
  expect(feed.relations[0]).toMatchObject({ relLabel: '推翻', quote: '原文', turn: 2 });
});

it('单个来源失败或降级不伪装成零，不阻塞其他来源，支持重试', async () => {
  read.list.mockResolvedValueOnce({ items: [], meta: { display_state: 'degraded' } });
  read.stats.mockResolvedValueOnce({ ...stats, meta: { display_state: 'degraded' } });
  read.relations.mockRejectedValueOnce(new Error('503'));
  read.plan.mockRejectedValueOnce(new Error('403'));
  await show('A');
  expect([...feed.failed].sort()).toEqual(['规划', '会议', '今日统计', '待复核关系'].sort());
  expect(feed).toMatchObject({ loading: false, plan: null, stats: null, relations: [{ status: 'active' }] });
  expect(feed.signals.map(x => x.key)).toEqual(['document:d']);
  await act(async () => feed.reload());
  expect(feed).toMatchObject({ loading: false, plan, stats, failed: [] });
});

it('旧版来源也可能标记为降级，保留有内容的规划和文档，空的降级结果不当成无事发生', async () => {
  const meta = { source: 'legacy', display_state: 'degraded' };
  const olderPlan = { ...plan, dailyFocus: [{ id: 'x' }], meta };
  read.plan.mockResolvedValueOnce(olderPlan);
  read.documents.mockResolvedValueOnce({ data: { items: [{ id: 'legacy', title: '旧合同' }] }, meta });
  await show('A');
  expect(feed).toMatchObject({ plan: olderPlan, failed: [] });
  expect(feed.signals.map(x => x.title)).toContain('旧合同');
  read.plan.mockResolvedValueOnce({ ...plan, meta });
  read.documents.mockResolvedValueOnce({ data: { items: [] }, meta });
  await act(async () => feed.reload());
  expect(feed.plan).toBeNull();
  expect([...feed.failed].sort()).toEqual(['规划', '文档'].sort());
});

it('同一工作区的重试优先，迟到的旧请求失败不能改变重试结果', async () => {
  let reject: (reason: Error) => void;
  read.plan.mockReturnValueOnce(new Promise((_, failed) => { reject = failed; }));
  await show('A');
  expect(feed.loading).toBe(true);
  await act(async () => feed.reload());
  expect(feed).toMatchObject({ plan, loading: false, failed: [] });
  await act(async () => reject(new Error('断网')));
  expect(feed).toMatchObject({ plan, loading: false, failed: [] });
});

it('损坏的列表条目不能导致首页崩溃或生成无效链接', async () => {
  read.list.mockResolvedValueOnce({ items: [{ title: '没有会议 ID' }] });
  read.documents.mockResolvedValueOnce({ data: { items: [null] } });
  await show('A');
  expect([...feed.failed].sort()).toEqual(['会议', '文档'].sort());
  expect(feed).toMatchObject({ plan, stats, signals: [], loading: false });
});

it('切区第一帧即移除旧内容，迟到的请求不能覆盖新区或重新登录后的状态', async () => {
  let resolve: (value: unknown) => void;
  read.plan.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await show('A');
  expect(feed.loading).toBe(true);
  expect(feed.stats).toEqual(stats);
  read.plan.mockResolvedValueOnce({ ...plan, memberHash: 'B' });
  read.list.mockResolvedValueOnce({ items: [] });
  read.documents.mockResolvedValueOnce({ data: { items: [] } });
  snapshots.length = 0;
  await show('B');
  expect(snapshots[0]).toMatchObject({ stats: null, plan: null, relations: [], signals: [] });
  expect(read.list.mock.calls[0][1].aborted).toBe(true);
  expect(read.documents.mock.calls[0][2].aborted).toBe(true);
  await act(async () => resolve(plan));
  expect(feed.plan.memberHash).toBe('B');
  expect(feed.signals).toEqual([]);
  await show();
  expect(feed).toMatchObject({ stats: null, plan: null, relations: [], signals: [] });
});

it('保留会议和文档各自最近的内容，避免频道被另一类的高频输入挤掉', async () => {
  read.list.mockResolvedValueOnce({ items: Array.from({ length: 8 }, (_, i) =>
    ({ id: 'm' + i, title: '采购' + i, occurred_at: '2025-01-04' })) });
  await show('A');
  expect(feed.signals.filter(s => s.source === 'meeting')).toHaveLength(6);
  expect(feed.signals.at(-1)?.key).toBe('document:d');
});

it.each([
  ['knowledge', ['documents']],
  ['meetings', ['list', 'stats', 'relations']],
  ['ceo', ['plan']],
] as const)('频道 %s 只加载本页用到的资料', async (scope, expected) => {
  await act(async () => { tree = create(<Probe workspace="A" scope={scope} />); });
  const called = Object.entries(read).filter(([,fn]) => fn.mock.calls.length).map(([name])=>name);
  expect(called.sort()).toEqual([...expected].sort());
});

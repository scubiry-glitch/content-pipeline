import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MeetingToday } from '../src/apps/meeting/today/MeetingToday';

const api = vi.hoisted(() => ({
  getTodayStats: vi.fn(), getRecentMeetings: vi.fn(), getTodayFollowUps: vi.fn(),
}));
const auth = vi.hoisted(() => ({ currentWorkspace: { id: 'a', name: '工作区甲' } }));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: api }));
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => auth }));

const item = (id: string) => ({
  id, text: '核实交付 ' + id, owner: '林一', date: '2026-05-11T09:00:00Z', meetingId: 'm-' + id,
});
const page = (ids: string[], total = ids.length) => ({
  items: ids.map(item), total, meta: { display_state: total ? 'ok' : 'empty' },
});
let root: ReactTestRenderer;
let go: ReturnType<typeof useNavigate>;
function View() {
  go = useNavigate();
  return <MeetingToday />;
}
const app = (path: string) => <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
  <View />
</MemoryRouter>;
async function render(path = '/meeting/today') {
  await act(async () => { root = create(app(path)); });
}
const text = () => root.root.findAll(n => typeof n.type === 'string').flatMap(n => n.children.filter(c => typeof c === 'string')).join('');
const links = () => root.root.findAllByType('a').map(node => node.props.href);
const press = async (label: string) => {
  const button = root.root.findAllByType('button').find(b => b.children.includes(label));
  expect(button).toBeDefined();
  await act(async () => button!.props.onClick());
};

beforeEach(() => {
  auth.currentWorkspace = { id: 'a', name: '工作区甲' };
  api.getTodayStats.mockResolvedValue({
    commitments: { total: 5, overdue: 1, dueThisWeek: 2 }, openQuestions: { total: 3, longUnresolved: 2 },
    newJudgments: { total: 4 }, previews: { overdue: [], due: [], unresolved: [], judgments: [] },
    meta: { display_state: 'ok' },
  });
  api.getRecentMeetings.mockResolvedValue(page([]));
  api.getTodayFollowUps.mockResolvedValue(page(['A']));
});
afterEach(() => { act(() => root?.unmount()); vi.resetAllMocks(); });

it('今天按原有分类进入明细，初次只取统计和最近解析，前进后退保留范围', async () => {
  await render();
  expect(api.getTodayStats).toHaveBeenCalledOnce();
  expect(api.getRecentMeetings).toHaveBeenCalledOnce();
  expect(api.getTodayFollowUps).not.toHaveBeenCalled();
  expect(text()).not.toContain('账本');
  for (const bucket of ['overdue', 'due', 'unresolved', 'judgments']) {
    expect(links()).toContain('/meeting/today?followUp=' + bucket);
  }
  const details = root.root.findAllByType('a').find(a => a.props.href.endsWith('followUp=overdue'));
  await act(async () => details!.props.onClick({ button: 0, preventDefault() {} }));
  expect(text()).toContain('核实交付 A');
  await act(async () => go(-1));
  expect(text()).toContain('今天先跟进什么');
  await act(async () => go(1));
  expect(text()).toContain('已逾期的承诺');
  expect(api.getTodayFollowUps.mock.lastCall?.[0].bucket).toBe('overdue');
});

it.each([
  ['due', '本周内将到期的承诺', '人物轴 · 全部承诺', 'people?tab=commitments'],
  ['overdue', '已逾期的承诺', '人物轴 · 全部承诺', 'people?tab=commitments'],
  ['unresolved', '超过两周未解决的问题', '项目轴 · 全部问题', 'projects?tab=questions'],
  ['judgments', '近 7 天新增判断', '知识轴 · 全部判断', 'knowledge?tab=cognition'],
])('明细直达 %s 只请求该分类，可看来源和相应轴', async (bucket, title, label, axis) => {
  await render('/meeting/today?followUp=' + bucket);
  expect(api.getTodayStats).not.toHaveBeenCalled();
  expect(api.getRecentMeetings).not.toHaveBeenCalled();
  expect(api.getTodayFollowUps.mock.lastCall?.[0]).toEqual({
    bucket, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, offset: 0, limit: 30,
  });
  expect(root.root.findByType('h1').children.join('')).toBe(title);
  expect(text()).toContain(label);
  expect(text()).toContain('林一');
  expect(text()).toContain('查看来源会议');
  expect(text()).toContain('返回今天');
  expect(links()).toEqual(expect.arrayContaining(['/meeting/today', '/meeting/axes/' + axis, '/meeting/m-A/a?dim=topics&returnTo=' + encodeURIComponent('/meeting/today?followUp=' + bucket)]));
});

it('下一页失败保留已显示的条目，重试使用同一偏移量', async () => {
  api.getTodayFollowUps.mockResolvedValueOnce(page(['A', 'B'], 3))
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page(['C'], 3));
  await render('/meeting/today?followUp=due');
  await press('加载更多');
  expect(text()).toContain('核实交付 A');
  await press('重试');
  expect(api.getTodayFollowUps.mock.calls.map(([params]) => params.offset)).toEqual([0, 2, 2]);
  expect(root.root.findAllByType('li')).toHaveLength(3);
  expect(text()).toContain('核实交付 C');
  expect(text()).not.toContain('加载更多');
});

it('降级时提供重试，成功空结果不显示伪造记录', async () => {
  api.getTodayFollowUps.mockResolvedValueOnce({ ...page([]), meta: { display_state: 'degraded' } })
    .mockResolvedValueOnce(page([]));
  await render('/meeting/today?followUp=unresolved');
  expect(text()).not.toContain('共 0');
  await press('重试');
  expect(text()).toContain('暂无');
  expect(text()).not.toContain('重试');
});

it('切换分类和工作区会丢弃旧数据及未完成的请求', async () => {
  let finish!: (value: unknown) => void;
  api.getTodayFollowUps.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(page(['B'])).mockResolvedValueOnce(page(['C']));
  await render('/meeting/today?followUp=due');
  await act(async () => go('/meeting/today?followUp=overdue'));
  await act(async () => finish(page(['A'])));
  expect(text()).not.toContain('核实交付 A');
  expect(text()).toContain('核实交付 B');
  auth.currentWorkspace = { id: 'b', name: '工作区乙' };
  await act(async () => root.update(app('/meeting/today?followUp=overdue')));
  expect(text()).not.toContain('核实交付 B');
  expect(text()).toContain('核实交付 C');
  expect(text()).toContain('工作区乙');
});

it('未知分类回到今天，不使用任意查询参数读取跟进', async () => {
  await render('/meeting/today?followUp=constructor');
  expect(api.getTodayFollowUps).not.toHaveBeenCalled();
  expect(text()).toContain('今天先跟进什么');
});

it('客户端传递筛选、分页和时区，并允许取消请求', async () => {
  const { meetingNotesApi } = await vi.importActual<typeof import('../src/api/meetingNotes')>('../src/api/meetingNotes');
  const fetch = vi.fn(async (..._args: unknown[]) => ({ ok: true, json: async () => page([]) }));
  vi.stubGlobal('fetch', fetch);
  try {
    const { signal } = new AbortController();
    await meetingNotesApi.getTodayFollowUps({ bucket: 'unresolved', offset: 30, limit: 30, timeZone: 'Australia/Sydney' }, signal);
    const [path, options] = fetch.mock.calls[0];
    const url = new URL(String(path), 'https://example.invalid');
    expect(url.pathname).toBe('/api/v1/meeting-notes/today/follow-ups');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      bucket: 'unresolved', offset: '30', limit: '30', timeZone: 'Australia/Sydney',
    });
    expect(options).toMatchObject({ signal });
  } finally { vi.unstubAllGlobals(); }
});

it.each([
  ['出现重复记录', page(['B'], 3)],
  ['总数增加', page(['C', 'D'], 4)],
  ['总数减少', page([], 1)],
] as const)('翻页时%s，回到第一批并保留加载更多', async (_label, changed) => {
  api.getTodayFollowUps.mockResolvedValueOnce(page(['A', 'B'], 3)).mockResolvedValueOnce(changed)
    .mockResolvedValueOnce(page(['D', 'E'], 3)).mockResolvedValueOnce(page(['F'], 3));
  await render('/meeting/today?followUp=overdue');
  await press('加载更多');
  expect(api.getTodayFollowUps.mock.calls.map(([params]) => params.offset)).toEqual([0, 2, 0]);
  expect(text()).not.toContain('核实交付 A');
  expect(text()).toContain('核实交付 D');
  expect(text()).toContain('列表已更新');
  await press('加载更多');
  expect(text()).toContain('核实交付 F');
  expect(text()).not.toContain('加载更多');
  expect(root.root.findAllByType('li')).toHaveLength(3);
});

it('翻页自动刷新失败后重试会重新读取首批，旧页不混入结果', async () => {
  api.getTodayFollowUps.mockResolvedValueOnce(page(['A', 'B'], 3)).mockResolvedValueOnce(page(['B'], 3))
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page(['D']));
  await render('/meeting/today?followUp=overdue');
  await press('加载更多');
  await press('重试');
  expect(api.getTodayFollowUps.mock.calls.map(([params]) => params.offset)).toEqual([0, 2, 0, 0]);
  expect(text()).not.toContain('核实交付 A');
  expect(text()).toContain('核实交付 D');
});

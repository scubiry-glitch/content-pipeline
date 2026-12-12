import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MeetingToday } from '../src/prototype/meeting/MeetingToday';

const { getTodayStats, listRuns, listMeetings, auth } = vi.hoisted(() => ({
  getTodayStats: vi.fn(), listRuns: vi.fn(), listMeetings: vi.fn(),
  auth: { currentWorkspace: { id: 'ws-a', name: '测试甲' } as { id: string; name: string } | null },
}));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: { getTodayStats, listRuns, listMeetings } }));
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => auth }));

const first = '19122830-64cb-488a-842f-8e158683faf1';
const second = 'ae136454-1fc8-4869-937b-be9057ca7464';
const run = (id: string, finishedAt: string) => ({
  state: 'succeeded', scope: { kind: 'meeting', id }, finishedAt,
});
const stats = {
  commitments: { total: 6, dueThisWeek: 2, overdue: 1 },
  openQuestions: { total: 3, longUnresolved: 2 },
  newJudgments: { total: 4 },
  previews: {
    due: [{ id: 'a', text: '发出验收清单', owner: '小林', meetingId: first, date: '2026-12-13T01:00:00Z' }],
    overdue: [], unresolved: [], judgments: [],
  },
  meta: { display_state: 'ok' },
};

let root: ReactTestRenderer;
const view = () => <MemoryRouter><MeetingToday /></MemoryRouter>;
const render = async () => { await act(async () => { root = create(view()); }); };
const text = () => root.root.findAll(node => typeof node.type === 'string')
  .flatMap(node => node.children.filter(c => typeof c === 'string')).join(' ');
const links = () => root.root.findAllByType('a').map((link) => link.props.href);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 13, 11, 0));
  auth.currentWorkspace = { id: 'ws-a', name: '测试甲' };
  getTodayStats.mockResolvedValue(stats);
  listRuns.mockResolvedValue({ items: [] });
  listMeetings.mockResolvedValue({ items: [] });
});
afterEach(() => {
  act(() => root?.unmount());
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('先显示工作区跟进，按本地日历分开展示本周剩余和逾期，可直接看明细与来源', async () => {
  await render();
  expect(getTodayStats).toHaveBeenCalledWith(Intl.DateTimeFormat().resolvedOptions().timeZone);
  expect(text()).toContain('星期日');
  expect(text()).toContain('12月13日');
  expect(text()).toContain('本周');
  expect(text()).toContain('已逾期');
  expect(text()).toContain('发出验收清单');
  expect(text()).toContain('小林');
  expect(text()).toContain('暂无新解析');
  expect(links()).toContain('/meeting/axes/people?tab=commitments');
  expect(links()).toContain('/meeting/' + first + '/a?dim=topics');
  expect(links()).toContain('/meeting/library');
  expect(text()).not.toMatch(/2026 · 04|API|Mock|未知轴/);
});

it('按完成时间排序和去重，仅用已完成的单场会议打开读页，标题缺失也可追溯', async () => {
  listRuns.mockResolvedValue({ items: [
    run(first, '2026-11-01T10:00:00Z'), run(second, '2026-11-02T10:00:00Z'), run(first, '2026-11-03T10:00:00Z'),
    { state: 'succeeded', scope: { kind: 'project', id: 'project' } },
    { state: 'running', scope: { kind: 'meeting', id: 'pending' } },
  ] });
  listMeetings.mockResolvedValue({ items: [{ id: first, title: '本周工作会' }] });
  await render();
  expect(listRuns).toHaveBeenCalledWith(expect.objectContaining({ state: 'succeeded', module: 'mn', scopeKind: 'meeting' }));
  expect(links().filter(href => href.endsWith('/a'))).toEqual(['/meeting/' + first + '/a', '/meeting/' + second + '/a']);
  expect(text()).toContain('本周工作会');
  expect(text()).not.toContain('generation-center');
});

it('统计与解析独立降级，可重试，不把不可用当作零或示例', async () => {
  getTodayStats.mockResolvedValueOnce({ ...stats, meta: { display_state: 'degraded' } });
  listRuns.mockResolvedValueOnce({ items: [], meta: { display_state: 'degraded' } });
  await render();
  expect(text()).toContain('跟进数据暂时无法加载');
  expect(text()).toContain('解析记录暂时无法加载');
  expect(text()).not.toMatch(/暂无新解析|发出验收清单|Mock|6000 万/);
  const retry = root.root.findAllByType('button').find(b => b.children.includes('重试'));
  await act(async () => { retry!.props.onClick(); });
  expect(text()).toContain('发出验收清单');
});

it('即使跟进统计未返回，也能独立看到解析记录，标题服务失败仍保留可用链接', async () => {
  getTodayStats.mockReturnValueOnce(new Promise(() => {}));
  listRuns.mockResolvedValue({ items: [run(first, '2026-11-03T10:00:00Z')] });
  listMeetings.mockRejectedValue(new Error('failed'));
  await render();
  expect(links()).toContain('/meeting/' + first + '/a');
  expect(text()).toContain('标题暂时无法加载');
  expect(text()).not.toContain('暂无新解析');
});

it('切换工作区立即清掉旧内容并忽略较晚返回的旧请求，无工作区不查询', async () => {
  let finish!: (r: unknown) => void;
  listRuns.mockReturnValueOnce(new Promise(r => { finish = r; }));
  await render();
  expect(text()).toContain('发出验收清单');
  getTodayStats.mockRejectedValueOnce(new Error('failed'));
  auth.currentWorkspace = { id: 'ws-b', name: '测试乙' };
  await act(async () => { root.update(view()); });
  await act(async () => { finish({ items: [run(second, '2026-11-03T10:00:00Z')] }); });
  expect(text()).not.toContain('发出验收清单');
  expect(text()).toContain('跟进数据暂时无法加载');
  expect(links()).not.toContain('/meeting/' + second + '/a');
  auth.currentWorkspace = null;
  await act(async () => { root.update(view()); });
  expect(text()).toContain('选择工作区');
  expect(listRuns).toHaveBeenCalledTimes(2);
});

it('会议列表降级时标题标明不可用，仍可凭任务记录打开来源', async () => {
  listRuns.mockResolvedValue({ items: [run(first, '2026-11-03T10:00:00Z')] });
  listMeetings.mockResolvedValue({ items: [], meta: { display_state: 'degraded' } });
  await render();
  expect(text()).toContain('标题暂时无法加载');
  expect(links()).toContain('/meeting/' + first + '/a');
});

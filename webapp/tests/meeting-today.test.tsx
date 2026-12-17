import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MeetingToday } from '../src/prototype/meeting/MeetingToday';

const { getTodayStats, getRecentMeetings, listRuns, listMeetings, auth } = vi.hoisted(() => ({
  getTodayStats: vi.fn(), getRecentMeetings: vi.fn(), listRuns: vi.fn(), listMeetings: vi.fn(),
  auth: { currentWorkspace: { id: 'ws-a', name: '测试甲' } as { id: string; name: string } | null },
}));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: { getTodayStats, getRecentMeetings, listRuns, listMeetings } }));
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => auth }));

const first = '19122830-64cb-488a-842f-8e158683faf1';
const second = 'ae136454-1fc8-4869-937b-be9057ca7464';
const recent = (id: string, title: string | null = null) => ({
  id, title, finishedAt: '2026-11-03T10:00:00Z',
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
  getRecentMeetings.mockResolvedValue({ items: [], meta: { display_state: 'empty' } });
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
  expect(links()).toContain('/meeting/' + first + '/a?dim=topics&returnTo=' + encodeURIComponent('/meeting/today?followUp=due'));
  expect(links()).toContain('/meeting/library');
  expect(text()).not.toMatch(/2026 · 04|API|Mock|未知轴/);
});

it('用一次轻量请求读取已经排序去重的最近会议，不再拉取运行列表和整页会议', async () => {
  getRecentMeetings.mockResolvedValue({ items: [recent(first, '本周工作会'), recent(second)] });
  await render();
  expect(getRecentMeetings).toHaveBeenCalledOnce();
  expect(listRuns).not.toHaveBeenCalled();
  expect(listMeetings).not.toHaveBeenCalled();
  expect(links().filter(href => href.endsWith('/a'))).toEqual(['/meeting/' + first + '/a', '/meeting/' + second + '/a']);
  expect(text()).toContain('本周工作会');
  expect(text()).toContain('查看会议纪要');
  expect(text()).not.toContain('generation-center');
});

it('统计与解析独立降级，可重试，不把不可用当作零或示例', async () => {
  getTodayStats.mockResolvedValueOnce({ ...stats, meta: { display_state: 'degraded' } });
  getRecentMeetings.mockResolvedValueOnce({ items: [], meta: { display_state: 'degraded' } });
  await render();
  expect(text()).toContain('跟进数据暂时无法加载');
  expect(text()).toContain('解析记录暂时无法加载');
  expect(text()).not.toMatch(/暂无新解析|发出验收清单|Mock|6000 万/);
  const retry = root.root.findAllByType('button').find(b => b.children.includes('重试'));
  await act(async () => { retry!.props.onClick(); });
  expect(text()).toContain('发出验收清单');
});

it('跟进统计尚未返回时已可打开最近会议，标题缺失也有可用链接', async () => {
  getTodayStats.mockReturnValueOnce(new Promise(() => {}));
  getRecentMeetings.mockResolvedValue({ items: [recent(first, '  ')] });
  await render();
  expect(links()).toContain('/meeting/' + first + '/a');
  expect(text()).toContain('查看会议纪要');
  expect(text()).not.toContain('暂无新解析');
});

it('切换工作区立即清掉旧内容并忽略较晚返回的旧请求，无工作区不查询', async () => {
  let finish!: (r: unknown) => void;
  getRecentMeetings.mockReturnValueOnce(new Promise(r => { finish = r; }));
  await render();
  expect(text()).toContain('发出验收清单');
  getTodayStats.mockRejectedValueOnce(new Error('failed'));
  auth.currentWorkspace = { id: 'ws-b', name: '测试乙' };
  await act(async () => { root.update(view()); });
  await act(async () => { finish({ items: [recent(second)] }); });
  expect(text()).not.toContain('发出验收清单');
  expect(text()).toContain('跟进数据暂时无法加载');
  expect(links()).not.toContain('/meeting/' + second + '/a');
  auth.currentWorkspace = null;
  await act(async () => { root.update(view()); });
  expect(text()).toContain('选择工作区');
  expect(getRecentMeetings).toHaveBeenCalledTimes(2);
});

it('最近会议请求失败可单独重试，不会重取跟进数据和整页列表', async () => {
  getRecentMeetings.mockRejectedValueOnce(new Error('断连')).mockResolvedValueOnce({ items: [recent(first, '例会')] });
  await render();
  expect(text()).toContain('解析记录暂时无法加载');
  expect(text()).toContain('发出验收清单');
  await act(async () => root.root.findAllByType('button').find(b => b.children.includes('重试'))!.props.onClick());
  expect(text()).toContain('例会');
  expect(links()).toContain('/meeting/' + first + '/a');
  expect(getRecentMeetings).toHaveBeenCalledTimes(2);
  expect(getTodayStats).toHaveBeenCalledOnce();
  expect(listMeetings).not.toHaveBeenCalled();
});

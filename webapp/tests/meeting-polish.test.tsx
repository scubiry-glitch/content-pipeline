import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { MeetingShell } from '../src/apps/meeting/MeetingShell';
import { GenerationCenter } from '../src/prototype/meeting/GenerationCenter';
import { MeetingScopeProvider } from '../src/prototype/meeting/_scopeContext';
import { meetingNotesApi } from '../src/api/meetingNotes';
import { MeetingDetailShell } from '../src/prototype/meeting/MeetingDetailShell';

vi.mock('../src/components/WorkspacePill', () => ({ WorkspacePill: () => null }));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: {
  listScopes: async () => [],
  listMeetings: async () => [],
  listRuns: async () => ({ items: [] }),
  getMeetingHealth: vi.fn(async () => null),
  getMeetingDetail: async (meetingId: string) => ({ analysis: { meetingId, title: '演示会' } }),
} }));
vi.mock('../src/apps/meeting/ask/MeetingAskProvider', () => ({
  MeetingAskProvider: ({ children }: React.PropsWithChildren) => children,
}));

let root: ReactTestRenderer;
afterEach(() => {
  act(() => root?.unmount());
  vi.unstubAllGlobals();
});

it('平板使用抽屉，打开和按 Escape 后分别聚焦关闭与打开按钮', async () => {
  let keydown: (e: { key: string }) => void;
  const focus = vi.fn();
  vi.stubGlobal('window', {
    matchMedia: (q: string) => ({
      matches: Number(q.match(/\d+/)?.[0]) >= 820,
      addEventListener() {}, removeEventListener() {},
    }),
    addEventListener: (k: string, fn: typeof keydown) => { if (k === 'keydown') keydown = fn; },
    removeEventListener() {},
  });
  await act(async () => {
    root = create(<MemoryRouter initialEntries={['/meeting/new']}>
      <MeetingShell />
    </MemoryRouter>, { createNodeMock: ({ props }) => ({ focus: () => focus(props['aria-label']) }) });
  });
  const trigger = root.root.findByProps({ 'aria-label': '打开导航' });
  act(() => trigger.props.onClick());
  expect(root.root.findByProps({ role: 'dialog' }).props['aria-modal']).toBe(true);
  expect(focus).toHaveBeenLastCalledWith('收起导航');
  act(() => keydown({ key: 'Escape' }));
  expect(trigger.props['aria-expanded']).toBe(false);
  expect(focus).toHaveBeenLastCalledWith('打开导航');
});

it('纪要三视图提供完整的辅助名称和当前页标识', async () => {
  await act(async () => {
    root = create(<MemoryRouter initialEntries={['/meeting/00000000-0000-4000-8000-000000000003/b']}>
      <Routes><Route path="/meeting/:id" element={<MeetingDetailShell />}><Route path="b" element={null} /></Route></Routes>
    </MemoryRouter>);
  });
  const links = root.root.findByProps({ 'aria-label': '纪要视图' }).findAllByType('a');
  expect(links.map(l => l.props['aria-label'])).toEqual(['读 · 议题与纪要', '析 · 分歧与人物', '核 · 复核与原文']);
  expect(links[1].props['aria-current']).toBe('page');
  expect(root.root.findAllByType('button').some(b => b.props.title?.includes('决策质量'))).toBe(false);
});

it('生成中心筛选控件有明确名称，切换到 CEO 后清空会议专属筛选', async () => {
  await act(async () => {
    root = create(<MemoryRouter initialEntries={['/meeting/generation-center']}>
      <MeetingScopeProvider><GenerationCenter /></MeetingScopeProvider>
    </MemoryRouter>);
  });
  const filters = () => root.root.findAllByType('select');
  expect(filters().map(control => control.props['aria-label'])).toEqual(['模块', '轴', '阶段']);
  await act(async () => filters()[1].props.onChange({ target: { value: 'knowledge' } }));
  await act(async () => filters()[0].props.onChange({ target: { value: 'ceo' } }));
  expect(filters().map(control => control.props['aria-label'])).toEqual(['模块', '轴']);
  expect(filters()[1].props.value).toBe('');
});

it('纪要体征只显示已返回的指标，质量为零仍可跳转', async () => {
  vi.mocked(meetingNotesApi.getMeetingHealth).mockResolvedValueOnce({
    quality: { overall: 0, dims: [], computedAt: '2026-12-12' },
    necessity: null, affect: null, tension: { peakIntensity: 0, count: 0 },
  });
  await act(async () => {
    root = create(<MemoryRouter initialEntries={['/meeting/00000000-0000-4000-8000-000000000003/b']}>
      <Routes><Route path="/meeting/:id" element={<MeetingDetailShell />}><Route path="b" element={null} /></Route></Routes>
    </MemoryRouter>);
  });
  const strip = root.root.findByProps({ 'aria-label': '会议体征' });
  expect(strip.findAllByType('button')).toHaveLength(1);
  expect(strip.findByType('button').children.join('')).toContain('0.00');
});

import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { MeetingDetailShell } from '../src/prototype/meeting/MeetingDetailShell';

vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: {
  getMeetingHealth: async () => null,
  getMeetingDetail: async (meetingId: string) => ({ analysis: { meetingId, title: '演示会' } }),
} }));
vi.mock('../src/apps/meeting/ask/MeetingAskProvider', () => ({
  MeetingAskProvider: ({ children }: React.PropsWithChildren) => children,
}));

const meeting = '00000000-0000-4000-8000-000000000003';
let root: ReactTestRenderer;
function Destination() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}
async function open(returnTo: string, suffix = '') {
  const path = '/meeting/' + meeting + '/a?dim=topics&' + new URLSearchParams({ returnTo }) + suffix;
  await act(async () => {
    root = create(<MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/meeting/:id" element={<MeetingDetailShell />}>
          <Route path="a" element={null} /><Route path="b" element={null} />
        </Route>
        <Route path="/meeting/library" element={<Destination />} /><Route path="/meeting/today" element={<Destination />} />
        <Route path="*" element={<Destination />} />
      </Routes>
    </MemoryRouter>);
  });
}
async function back() {
  const button = root.root.findAllByType('button').find(node => node.props['aria-label']?.startsWith('返回'));
  await act(async () => button!.props.onClick());
  return root.root.findByType('output').children.join('');
}
afterEach(() => act(() => root?.unmount()));

it.each(['due', 'overdue', 'unresolved', 'judgments'])('切换纪要页签后仍可返回今天的 %s 明细', async bucket => {
  const to = '/meeting/today?followUp=' + bucket;
  await open(to);
  const next = root.root.findAllByType('a').find(a => a.props.href.startsWith('/meeting/' + meeting + '/b'));
  await act(async () => next!.props.onClick({ button: 0, preventDefault() {} }));
  expect(await back()).toBe(to);
});

it.each([
  '/meeting/today', '/meeting/today?followUp=unknown', '/meeting/today?followUp=due&x=1',
  '/meeting/today?followUp=due#more', '/meeting/today?followUp=due&followUp=overdue',
  '//example.test/meeting/today?followUp=due', '/meeting/../meeting/today?followUp=due',
])('非规范来源回到会议库 %s', async to => {
  await open(to);
  expect(await back()).toBe('/meeting/library');
});

it('不接受多个返回地址', async () => {
  await open('/meeting/today?followUp=due', '&returnTo=//example.test');
  expect(await back()).toBe('/meeting/library');
});

it('保留已有的知识库安全返回路径', async () => {
  const to = '/kb/graph?diag=dirty';
  await open(to);
  expect(await back()).toBe(to);
});

import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { meetingNotesApi } from '../src/api/meetingNotes';
import { SharedMeetingDetailShell } from '../src/prototype/meeting/SharedMeetingDetailShell';
import { VariantThreads } from '../src/prototype/meeting/VariantThreads';

vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ user: null, currentWorkspace: null }) }));
vi.mock('../src/shared/useIsMobile', () => ({ useIsMobile: () => false }));

let root: ReactTestRenderer;
const text = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(text).join('');
const claim = '下次评审之前需要逐项核对每个门店的排期和库存，保证所有来源都有复核记录';
async function render(tab: string, people = true) {
  vi.spyOn(meetingNotesApi, 'getSharedMeeting').mockResolvedValue({
    meeting: {
      meetingId: 'm', title: '评审', runSource: { state: 'succeeded' },
      participants: people ? ['小林', '小周', '小何'].map((name, i) => ({ id: 'local:' + (i + 1), name })) : [],
      sections: [
        { id: 'cross-view', body: [{ id: 'claim', claimBy: 'p1', claim }] },
        { id: 'new-cognition', body: [{ id: 'new', who: 'p2', after: '优先核实运输时间' }] },
        { id: 'consensus', body: [{ id: 'cons', kind: 'consensus', text: '周五再评审', supportedBy: ['p1', 'p2', 'p3'] }] },
        { id: 'tension', body: [{ id: 't', topic: '交付压力', between: ['p1', 'p3'],
          source_review: { kind: 'reported', evidence: [{ party: 'p3', speaker: 'p1', reported: true }] } }] },
      ],
    },
    health: { affect: { samples: [{ t_sec: 0, valence: 0, intensity: 0.4 }, { t_sec: 600, valence: 0.5, intensity: 0.8 }] } },
  });
  await act(async () => { root = create(<MemoryRouter initialEntries={['/meeting/shared/token/detail/b?view=' + tab]}>
    <Routes><Route path="/meeting/shared/:token/detail" element={<SharedMeetingDetailShell />}>
      <Route path="b" element={<VariantThreads />} /></Route></Routes></MemoryRouter>); });
}
afterEach(() => { act(() => root?.unmount()); vi.restoreAllMocks(); });

it('没有时间戳的人物观点按有依据的署名分组，保留全文和全部共识支持者', async () => {
  await render('people');
  const threads = root.root.findByProps({ id: 'sec-threads' });
  expect(text(threads)).not.toMatch(/118|MRI|30m|90m/);
  expect(text(threads)).toContain(claim);
  const group = (name: string) => text(threads.findByProps({ 'aria-label': name + '的观点' }));
  expect(group('小林')).toContain('交付压力');
  expect(group('小何')).not.toContain('交付压力');
  expect(group('小何')).toContain('周五再评审');
  expect(group('小周')).toContain('优先核实运输时间');
  expect(group('小周')).not.toContain(claim);
});

it('无法归属观点时保留明确空态', async () => {
  await render('people', false);
  const shown = text(root.root.findByProps({ id: 'sec-threads' }));
  expect(shown).toContain('暂无可确认归属的观点');
  expect(shown).not.toContain('陈汀');
});

it('情绪曲线沿用真实采样时间并把秒换算为分钟', async () => {
  await render('affect');
  const shown = text(root.root.findByProps({ id: 'affect-section' }));
  expect(shown).toContain('10m');
  expect(shown).not.toContain('600m');
});

import React from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { meetingNotesApi } from '../src/api/meetingNotes';
import { SharedMeetingDetailShell } from '../src/prototype/meeting/SharedMeetingDetailShell';
import { VariantEditorial } from '../src/prototype/meeting/VariantEditorial';
import { VariantThreads } from '../src/prototype/meeting/VariantThreads';

vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ user: null, currentWorkspace: null }) }));
vi.mock('../src/shared/useIsMobile', () => ({ useIsMobile: () => false }));

const visibleText = (node: ReactTestInstance | string): string => typeof node === 'string'
  ? node : node.children.map(visibleText).join('');

// P6.17：共识与分歧只在「析」（/b?view=consensus）；旧 /a?dim=consensus 深链跳转过去
for (const [label, entry] of [['析 · 共识与分歧', 'b?view=consensus'], ['旧 A 深链跳转', 'a?dim=consensus']] as const) {
  it(`共享页按已确认人物归并同一人的观点，保留两种主张（${label}）`, async () => {
    const get = vi.spyOn(meetingNotesApi, 'getSharedMeeting').mockResolvedValue({
      meeting: {
        meetingId: 'm', title: '收储方案讨论', runSource: { state: 'succeeded' },
        participants: [{ id: 'local:1', name: '说话人1', rawLabel: '说话人1' }],
        sections: [{ id: 'consensus', body: [{ id: 'D1', kind: 'divergence', text: '收储定价的两面权衡',
          supportedBy: [], sides: [
            { stance: '低价回收无法实现目标', reason: '覆盖存量资产', by: ['confirmed-person'] },
            { stance: '高价回收带来流通压力', reason: '需要覆盖资金成本', by: ['local:1'] },
          ] }, { id: 'D2', kind: 'divergence', text: '转述待核的收费顾虑', supportedBy: [], sides: [
            { stance: '先试用再决定收费', reason: '先确认服务效果', by: ['confirmed-person'] },
            { stance: '对方担心收费引起议论（转述）', reason: '没有对方的直接发言', by: [] },
          ] }] }],
      },
      presentation: {
        personNames: { 'confirmed-person': '甲' },
        participantReview: { '说话人1': { reviewed: true, canonicalName: '甲', confirmedId: 'confirmed-person' } },
      },
    });
    let root: ReturnType<typeof create> | undefined;
    try {
      await act(async () => { root = create(<MemoryRouter initialEntries={[`/meeting/shared/token/detail/${entry}`]}>
        <Routes><Route path="/meeting/shared/:token/detail" element={<SharedMeetingDetailShell />}>
          <Route path="a" element={<VariantEditorial />} />
          <Route path="b" element={<VariantThreads />} />
        </Route></Routes>
      </MemoryRouter>); });
      const section = root!.root.findByProps({ 'aria-label': '同一署名下的观点' });
      const shown = visibleText(section);
      for (const text of ['低价回收无法实现目标', '高价回收带来流通压力', '覆盖存量资产', '需要覆盖资金成本', '甲']) {
        expect(shown).toContain(text);
      }
      const pending = visibleText(root!.root.findByProps({ 'aria-label': '归属待核的观点' }));
      for (const text of ['转述待核的收费顾虑', '先试用再决定收费', '对方担心收费引起议论（转述）', '没有对方的直接发言', '发言归属待核']) {
        expect(pending).toContain(text);
      }
      expect(pending).not.toContain('低价回收无法实现目标');
    } finally {
      if (root) act(() => root!.unmount());
      get.mockRestore();
    }
  });
}

import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter, Routes, Route, useOutletContext } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { SharedMeetingDetailShell } from '../src/prototype/meeting/SharedMeetingDetailShell';
import { adaptApiAnalysis } from '../src/prototype/meeting/_apiAdapters';
import { meetingNotesApi } from '../src/api/meetingNotes';
import { VariantWorkbench } from '../src/prototype/meeting/VariantWorkbench';
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ user: null, currentWorkspace: null }) }));
vi.mock('../src/shared/useIsMobile', () => ({ useIsMobile: () => false }));

it('共享 C 视图读取与普通页相同的完整精读数据，不丢失星云、共识和观点对位', async () => {
  const get = vi.spyOn(meetingNotesApi, 'getSharedMeeting').mockImplementation(async (_token, view) => ({
    meeting: { meetingId: 'm', title: '评审', runSource: { state: 'succeeded' }, sections: view === 'A' ? [
      { id: 'focus-map', body: [{ who: 'p', themes: ['上线准备'], returnsTo: 2 }] },
      { id: 'consensus', body: [{ id: 'c', kind: 'consensus', text: '补齐协议', supportedBy: ['p'], sides: [] }] },
      { id: 'cross-view', body: [{ id: 'v', claimBy: 'p', claim: '先核对范围', responses: [] }] },
    ] : [] },
  }));
  function Probe() {
    const ctx = useOutletContext<{ meetingDetail: { analysis: unknown } }>();
    const a = adaptApiAnalysis(ctx.meetingDetail?.analysis);
    return <div>{JSON.stringify({ focus: a.focusMap, consensus: a.consensus, cross: a.crossView })}</div>;
  }
  let root: ReturnType<typeof create> | undefined;
  try {
    await act(async () => { root = create(<MemoryRouter initialEntries={['/meeting/shared/token/detail/c']}><Routes>
      <Route path="/meeting/shared/:token/detail" element={<SharedMeetingDetailShell />}><Route path="c" element={<Probe />} /></Route>
    </Routes></MemoryRouter>); });
    expect(get).toHaveBeenCalledWith('token', 'A');
    const shown = JSON.stringify(root!.toJSON());
    for (const text of ['上线准备', '补齐协议', '先核对范围']) expect(shown).toContain(text);
  } finally { if (root) act(() => root!.unmount()); get.mockRestore(); }
});

it('共享工作台保留内容，隐藏需要成员权限的追问入口', async () => {
  const get = vi.spyOn(meetingNotesApi, 'getSharedMeeting').mockResolvedValue({ meeting: {
    meetingId: 'm', title: '评审', participants: [], runSource: { state: 'succeeded' }, sections: [], axes: {},
  } });
  let root: ReturnType<typeof create> | undefined;
  try {
    await act(async () => { root = create(<MemoryRouter initialEntries={['/meeting/shared/token/detail/b']}><Routes>
      <Route path="/meeting/shared/:token/detail" element={<SharedMeetingDetailShell />}><Route path="b" element={<VariantWorkbench />} /></Route>
    </Routes></MemoryRouter>); });
    expect(JSON.stringify(root!.toJSON())).toContain('三栏工作台');
    expect(JSON.stringify(root!.toJSON())).not.toContain('追问此会');
  } finally { if (root) act(() => root!.unmount()); get.mockRestore(); }
});

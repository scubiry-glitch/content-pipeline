import React from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { MemoryRouter, Routes, Route, useOutletContext } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { SharedMeetingDetailShell } from '../src/prototype/meeting/SharedMeetingDetailShell';
import { adaptApiAnalysis } from '../src/prototype/meeting/_apiAdapters';
import { meetingNotesApi } from '../src/api/meetingNotes';
import { VariantEditorial } from '../src/prototype/meeting/VariantEditorial';
import { VariantThreads } from '../src/prototype/meeting/VariantThreads';

let mobileMock = false;
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ user: null, currentWorkspace: null }) }));
vi.mock('../src/shared/useIsMobile', () => ({ useIsMobile: () => mobileMock }));

beforeEach(() => {
  mobileMock = false;
});

const visibleText = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(visibleText).join('');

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

it('共享「析」视图四个 tab 齐全，不显示需要成员权限的追问入口', async () => {
  const get = vi.spyOn(meetingNotesApi, 'getSharedMeeting').mockResolvedValue({ meeting: {
    meetingId: 'm', title: '评审', participants: [], runSource: { state: 'succeeded' }, sections: [], axes: {},
  } });
  let root: ReturnType<typeof create> | undefined;
  try {
    await act(async () => { root = create(<MemoryRouter initialEntries={['/meeting/shared/token/detail/b']}><Routes>
      <Route path="/meeting/shared/:token/detail" element={<SharedMeetingDetailShell />}><Route path="b" element={<VariantThreads />} /></Route>
    </Routes></MemoryRouter>); });
    const shown = visibleText(root!.root);
    for (const label of ['张力', '共识与分歧', '人物', '情绪']) expect(shown).toContain(label);
    expect(shown).not.toContain('追问此会');
  } finally { if (root) act(() => root!.unmount()); get.mockRestore(); }
});

it('分享详情头部隐藏内部 UUID，移动端使用两行防挤压布局', async () => {
  mobileMock = true;
  const uuid = '211b0550-2e8e-465c-8701-1b77be57ed59';
  const get = vi.spyOn(meetingNotesApi, 'getSharedMeeting').mockResolvedValue({
    meeting: {
      meetingId: uuid,
      title: '2026-12-10 “苏品苏货”出省进京',
      date: '2026-12-10',
      runSource: { state: 'succeeded' },
      sections: [],
    },
  });
  let root: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      root = create(
        <MemoryRouter initialEntries={['/meeting/shared/token/detail/a']}>
          <Routes>
            <Route path="/meeting/shared/:token/detail" element={<SharedMeetingDetailShell />}>
              <Route path="a" element={<div />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
    const header = root!.root.findByType('header');
    expect(header.props.style.flexDirection).toBe('column');
    expect(visibleText(header)).not.toContain(uuid);
    expect(visibleText(header)).toContain('只读分享');
    // P6.17：分享页只有「读 / 析」，没有「核」
    const tabs = header.findAll((n) => typeof n.props?.to === 'string').map((n) => n.props.to);
    expect([...new Set(tabs)]).toEqual(['a', 'b']);
    // 标题已自带日期时，顶栏不再重复渲染一遍日期
    expect(visibleText(header).match(/2026-12-10/g)?.length).toBe(1);
    const badge = header.findAllByType('span').find((s) => visibleText(s).includes('只读分享'));
    expect(badge?.props.style?.whiteSpace).toBe('nowrap');
    expect(badge?.props.style?.flexShrink).toBe(0);
  } finally {
    if (root) act(() => root!.unmount());
    get.mockRestore();
  }
});

it('分享精读页默认落在议题脉络 tab；若本场无议题则回落到常规纪要且支持手动切回', async () => {
  const withTopics = vi.spyOn(meetingNotesApi, 'getSharedMeeting').mockResolvedValue({
    meeting: {
      meetingId: 'm-topics',
      title: '苏品苏货对接会',
      date: '2026-12-10',
      runSource: { state: 'succeeded' },
      sections: [{ id: 'minutes', body: { tldr: '常规纪要摘要' } }],
    },
    presentation: {
      topics: {
        meta: { source: 'staged', freshness: null, display_state: 'ok', proposed_relation_count: 0 },
        targetKind: 'meeting',
        targetId: 'm-topics',
        title: '苏品苏货对接会',
        topics: [{
          id: 't1', kind: 'agenda', title: '汽车以旧换新补贴衔接',
          anchors: [1], summary: '', tags: [],
          backgroundFacts: [], decisions: [], openQuestions: [], risks: [], stances: [],
          hasTension: false, hasChronicQuestion: false, needsReview: false,
          proposedRelationCount: 0, unownedCount: 0,
          meta: { source: 'staged', freshness: null, display_state: 'ok', proposed_relation_count: 0 },
        }],
      },
      topicError: null,
      personNames: {},
      participantReview: {},
    },
  });
  let root: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      root = create(
        <MemoryRouter initialEntries={['/meeting/shared/tok-1/detail/a']}>
          <Routes>
            <Route path="/meeting/shared/:token/detail" element={<SharedMeetingDetailShell />}>
              <Route path="a" element={<VariantEditorial />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
    const shown = visibleText(root!.root);
    expect(shown).toContain('汽车以旧换新补贴衔接');
    expect(shown).not.toContain('常规纪要摘要');
    // 单场会议精读页不再在议题视图里重复拼一次会议标题
    expect(shown).not.toContain('苏品苏货对接会 · 议题总览');
    expect(shown).toContain('议题总览');
  } finally {
    if (root) act(() => root!.unmount());
    withTopics.mockRestore();
  }

  const withoutTopics = vi.spyOn(meetingNotesApi, 'getSharedMeeting').mockResolvedValue({
    meeting: {
      meetingId: 'm-empty',
      title: '旧版会议',
      date: '2026-12-10',
      runSource: { state: 'succeeded' },
      sections: [{ id: 'minutes', body: { tldr: '旧版常规纪要摘要' } }],
    },
    presentation: {
      topics: {
        meta: { source: 'staged', freshness: null, display_state: 'empty', proposed_relation_count: 0 },
        targetKind: 'meeting',
        targetId: 'm-empty',
        title: '旧版会议',
        topics: [],
      },
      topicError: null,
      personNames: {},
      participantReview: {},
    },
  });
  try {
    await act(async () => {
      root = create(
        <MemoryRouter initialEntries={['/meeting/shared/tok-2/detail/a']}>
          <Routes>
            <Route path="/meeting/shared/:token/detail" element={<SharedMeetingDetailShell />}>
              <Route path="a" element={<VariantEditorial />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
    expect(visibleText(root!.root)).toContain('旧版常规纪要摘要');
    expect(visibleText(root!.root)).not.toMatch(/DECISION|Action Items|Open Risks|会议决议|行动项|待处理风险/);

    const topicsBtn = root!.root.findAllByType('button').find((b) => visibleText(b).includes('议题脉络'));
    expect(topicsBtn).toBeDefined();
    await act(async () => { topicsBtn!.props.onClick(); });
    expect(visibleText(root!.root)).toContain('尚未抽取到议题节点');
  } finally {
    if (root) act(() => root!.unmount());
    withoutTopics.mockRestore();
  }
});

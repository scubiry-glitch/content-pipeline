import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EvidenceAskButton, KnowledgeEvidenceAskProvider } from '../src/apps/knowledge/KnowledgeEvidenceAsk';
import { StorylineAsk } from '../src/apps/knowledge/StorylineAsk';
import { knowledgeRequest } from '../src/apps/knowledge/knowledgeApi';
import { meetingNotesApi } from '../src/api/meetingNotes';

vi.mock('../src/shared/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../src/apps/knowledge/knowledgeApi', () => ({
  knowledgeRequest: vi.fn(),
  knowledgeHeaders: () => ({ Authorization: 'Bearer demo' }),
}));
vi.mock('../src/api/meetingNotes', () => ({
  meetingNotesApi: { getAskRespondents: vi.fn() },
}));

const reqMock = vi.mocked(knowledgeRequest);
const respMock = vi.mocked(meetingNotesApi.getAskRespondents);

const M1 = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  vi.clearAllMocks();
  respMock.mockResolvedValue({ participants: [], roster: [], experts: [], turnCount: 10 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('StorylineAsk 展开后才拉取材料，确认后才能点击推荐问题并渲染跨会引用链接', async () => {
  reqMock.mockResolvedValue({
    data: {
      enabled: true,
      revision: 'r'.repeat(64),
      title: '试点交付',
      goal: '完成验收',
      totalMembers: 2,
      truncated: false,
      prompts: ['这条线的现状和最新变化是什么？'],
      facts: [
        {
          id: 1,
          date: '2026-11-01',
          kind: '决定',
          text: '分两批交付',
          citation: { meetingId: M1, turn: 8 },
          source: { kind: 'meeting_signal', id: 'd1' },
        },
        {
          id: 2,
          date: '2026-11-05',
          kind: '文档',
          text: '交付手册',
          source: { kind: 'document', id: 'doc1' },
        },
      ],
    },
  });

  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      <MemoryRouter>
        <StorylineAsk ctx={{ workspaceId: 'w1', scopeId: 's1' }} lineKey="line-a" lineLabel="试点交付" />
      </MemoryRouter>,
    );
  });
  expect(reqMock).not.toHaveBeenCalled();

  const btn = (text: string) => tree.root.findAllByType('button').find((b) => b.children.join('') === text)!;
  await act(async () => {
    btn('问这条线').props.onClick();
  });
  expect(reqMock).toHaveBeenCalledWith(
    '/knowledge/storylines/line-a/ask-context?workspaceId=w1&scopeId=s1',
    'GET',
    expect.any(AbortSignal),
  );

  expect(btn('开始提问').props.disabled).toBe(true);
  expect(btn('这条线的现状和最新变化是什么？').props.disabled).toBe(true);

  const sent: any[] = [];
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    sent.push({ url: String(input), headers: init?.headers, body: JSON.parse(String(init?.body)) });
    return new Response(
      'event: content\ndata: {"delta":"参考 材料 #1 和 证据 #2。"}\n\nevent: done\ndata: {}\n\n',
    );
  });

  await act(async () => {
    tree.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } });
  });
  await act(async () => {
    btn('这条线的现状和最新变化是什么？').props.onClick();
  });

  expect(sent).toHaveLength(1);
  expect(sent[0].url).toContain('/knowledge/storylines/line-a/ask?workspaceId=w1&scopeId=s1');
  expect(sent[0].headers.Authorization).toBe('Bearer demo');
  expect(sent[0].body).toEqual({
    confirmed: true,
    revision: 'r'.repeat(64),
    question: '这条线的现状和最新变化是什么？',
    history: [],
  });
  const hrefs = tree.root.findAllByType('a').map((a) => a.props.href);
  expect(hrefs).toContain(`/meeting/${M1}/c?tab=transcript&turn=8`);
  expect(hrefs).toContain('/kb/nodes/doc1?kind=document&scopeId=s1');
  expect(tree.root.findAllByType('button').some((b) => b.children.join('').includes('预览'))).toBe(false);
  fetchSpy.mockRestore();
  act(() => tree.unmount());
});

it('KnowledgeEvidenceAskProvider 无 provider 或无效 meetingId 时隐藏按钮，切换不同会议时直接打开新会议抽屉', async () => {
  expect(
    create(<EvidenceAskButton meetingId={M1} focus={{ kind: '决定', title: 'X' }} />).toJSON(),
  ).toBeNull();

  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      <MemoryRouter>
        <KnowledgeEvidenceAskProvider>
          <EvidenceAskButton meetingId="not-a-uuid" label="无效" focus={{ kind: '决定', title: 'bad' }} />
          <EvidenceAskButton
            meetingId={M1}
            meetingTitle="会议一"
            label="问甲"
            focus={{ kind: '决定', title: '决议甲', turns: [3] }}
          />
          <EvidenceAskButton
            meetingId={M2}
            meetingTitle="会议二"
            label="问乙"
            focus={{ kind: '承诺', title: '承诺乙', turns: [9] }}
          />
        </KnowledgeEvidenceAskProvider>
      </MemoryRouter>,
    );
  });

  const findBtn = (label: string) =>
    tree.root.findAllByType('button').find((b) => b.children.join('') === label);
  expect(findBtn('无效')).toBeUndefined();

  await act(async () => {
    findBtn('问甲')!.props.onClick({ stopPropagation() {}, preventDefault() {} });
  });
  await act(async () => {
    await import('../src/apps/knowledge/KnowledgeEvidenceAskHost');
    await Promise.resolve();
  });
  expect(respMock).toHaveBeenCalledWith(M1);
  expect(JSON.stringify(tree.toJSON())).toContain('决议甲');
  expect(JSON.stringify(tree.toJSON())).toContain('会议一');

  await act(async () => {
    findBtn('问乙')!.props.onClick({ stopPropagation() {}, preventDefault() {} });
  });
  expect(respMock).toHaveBeenCalledWith(M2);
  expect(JSON.stringify(tree.toJSON())).toContain('承诺乙');
  expect(JSON.stringify(tree.toJSON())).toContain('会议二');
  act(() => tree.unmount());
});

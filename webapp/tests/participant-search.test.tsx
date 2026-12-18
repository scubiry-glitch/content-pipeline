import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi, afterEach } from 'vitest';
import { ParticipantReviewPanel } from '../src/prototype/meeting/_reviewPanels';
import type { ParticipantReviewCandidate, SpeakerClue } from '../src/api/meetingNotes';

const api = vi.hoisted(() => ({
  getMeetingScopeBindings: vi.fn(async () => ({ items: [] })),
  listPeopleRoster: vi.fn(async () => ({ items: [] })),
  adviseSpeaker: vi.fn(),
  bindParticipant: vi.fn(),
  mergePeople: vi.fn(),
  createPerson: vi.fn(),
}));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: api }));
vi.mock('../src/apps/meeting/ask/askContext', () => ({ AskButton: () => null }));
let view: ReactTestRenderer;
afterEach(() => {
  act(() => view.unmount());
  vi.useRealTimers();
  vi.clearAllMocks();
});
function panel(clues: SpeakerClue[], candidates: ParticipantReviewCandidate[] = []) {
  vi.useFakeTimers();
  const name = '会议室-视频中发言人-01';
  act(() => {
    view = create(
      <ParticipantReviewPanel
        meetingId="m"
        participants={[{ name }]}
        loaded
        entries={{
          [name]: {
            participantId: 'p',
            sourceVersion: 'v',
            reviewed: false,
            rejected: false,
            canonicalName: null,
            candidates,
            clues,
          },
        }}
      />,
    );
  });
  return {
    click: async (label: string) =>
      act(async () => {
        await view.root
          .findAllByType('button')
          .find((b) => b.children.join('') === label)!
          .props.onClick();
      }),
    input: () => view.root.findAllByType('input').find((i) => i.props.placeholder?.includes('搜索人名'))!,
    wait: () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      }),
  };
}
it('确认按钮自动带入原稿首选并允许切换，未绑定项目也可搜索，只确认本场', async () => {
  const { click, input, wait } = panel(['林晴', '林青'].map((name) => ({ kind: 'dialogue', name, quotes: [] })));
  await click('确认');
  expect(input().props.value).toBe('林晴');
  await wait();
  expect(api.listPeopleRoster).toHaveBeenCalledWith(expect.objectContaining({ q: '林晴' }));
  await click('林青');
  expect(input().props.value).toBe('林青');
  await wait();
  expect(api.listPeopleRoster).toHaveBeenLastCalledWith(expect.objectContaining({ q: '林青' }));
  expect(
    view.root
      .findAllByType('input')
      .filter((i) => i.props.type === 'radio')
      .map((i) => i.props.checked),
  ).toEqual([true, false]);
  expect(api.bindParticipant).not.toHaveBeenCalled();
  expect(api.mergePeople).not.toHaveBeenCalled();
  expect(api.createPerson).not.toHaveBeenCalled();
});
it('批量模型给出的档案名优先，保留跨会署名，职责不作为姓名', async () => {
  api.adviseSpeaker.mockResolvedValue({
    items: [
      { person: { id: 'x', canonicalName: '周平' }, tier: 'medium', reason: '交接', caveat: '待核', quotes: [] },
    ],
    leads: [{ role: '会议主持', quotes: [] }],
  });
  const { click, input } = panel([
    {
      kind: 'dialogue',
      name: '周总',
      quotes: [],
      related: { name: '周明', meetingId: 'other', title: '另场', line: 2, text: '原话', term: '交接' },
    },
  ]);
  await click('全部推荐');
  await click('确认发送并推荐');
  await click('确认');
  expect(input().props.value).toBe('周平');
  await click('周明');
  expect(input().props.value).toBe('周明');
});

it('已有同名候选即使没有标为人物也不提示重复新建', async () => {
  const { click, wait } = panel([], [{
    person: { id: 'existing', canonicalName: '陈晓宁', aliases: [], role: null, org: null, personKind: null },
    score: 1, reasons: ['规范名精确匹配'],
  }]);
  await click('确认');
  await wait();
  expect(JSON.stringify(view.toJSON())).toContain('确认是此人');
  expect(JSON.stringify(view.toJSON())).not.toContain('新建为独立人物');
});

it('无档案时可从点名线索预填新建，等待用户确认', async () => {
  const { click, wait, input } = panel([{ kind: 'dialogue', name: '陈晓宁', quotes: [] }]);
  await click('确认');
  await wait();
  expect(input().props.value).toBe('陈晓宁');
  expect(JSON.stringify(view.toJSON())).toContain('新建为独立人物');
  expect(api.createPerson).not.toHaveBeenCalled();
});

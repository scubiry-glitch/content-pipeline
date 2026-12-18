import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi, afterEach } from 'vitest';
import { ParticipantReviewPanel } from '../src/prototype/meeting/_reviewPanels';
import type { ParticipantReview, ParticipantReviewCandidate, SpeakerClue } from '../src/api/meetingNotes';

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
function panel(clues: SpeakerClue[], candidates: ParticipantReviewCandidate[] = [], companions?: ParticipantReview["companions"]) {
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
            clues, companions,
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
  expect(view.root.findAllByType('input').some(i => i.props.type === 'radio')).toBe(false);
  expect(JSON.stringify(view.toJSON())).toContain('仅本场');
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

it('推荐首屏只呈现身份和本场操作，手动查找保留预填，合并需单独进入', async () => {
  const { click, input } = panel([], [{
    person: { id: 'p2', canonicalName: '陈晓宁', aliases: [], role: null, org: null, personKind: 'person' },
    score: 1, reasons: ['规范名精确匹配'],
  }]);
  await click('确认');
  const modal = () => view.root.findByType('dialog');
  expect(modal().findAllByType('input')).toHaveLength(0);
  expect(modal().findAllByType('select')).toHaveLength(0);
  expect(JSON.stringify(view.toJSON())).not.toContain('全局人物合并');
  await click('查找其他人');
  expect(input().props.value).toBe('陈晓宁');
  await click('全局人物合并');
  expect(JSON.stringify(view.toJSON())).toContain('所有会议');
  await click('返回本场确认');
  expect(JSON.stringify(view.toJSON())).toContain('确认是此人');
  expect(api.mergePeople).not.toHaveBeenCalled();
  expect(api.bindParticipant).not.toHaveBeenCalled();
});

it('切换推荐只改变选择，取消确认不会绑定或合并', async () => {
  const { click } = panel([], ['张兰', '陈晓宁'].map((canonicalName, i) => ({
    person: { id: String(i), canonicalName, aliases: [], role: null, org: null, personKind: 'person' },
    score: 1, reasons: ['历史确认'],
  })));
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  try {
    await click('确认');
    await click('陈晓宁');
    expect(confirm).not.toHaveBeenCalled();
    await click('确认是此人');
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('陈晓宁'));
    expect(api.bindParticipant).not.toHaveBeenCalled();
    expect(api.mergePeople).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('疑似换人时只登记出席，保留原声道', async () => {
  const { click } = panel([], [{
    person: { id: 'other', canonicalName: '陈兰', aliases: [], role: null, org: null, personKind: 'person' },
    attendanceOnly: true, score: 0.5, reasons: ['前后称呼冲突'],
  }]);
  vi.stubGlobal('confirm', () => true);
  try {
    await click('确认');
    expect(JSON.stringify(view.toJSON())).not.toContain('确认是此人');
    await click('仅登记参会');
    expect(api.bindParticipant).toHaveBeenCalledWith('m', expect.objectContaining({
      attendanceOnly: true, participantId: 'p', targetPersonId: 'other',
    }));
    expect(api.mergePeople).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it('出席已登记时允许核对依据，不重复确认或归属整段发言', async () => {
  const { click } = panel([], [{
    person: { id: 'other', canonicalName: '陈兰', aliases: [], role: null, org: null, personKind: 'person' },
    attendanceOnly: true, attendanceRecorded: true, score: 0.5, reasons: ['前后称呼冲突'],
  }]);
  await click('确认');
  const buttons = view.root.findByType('dialog').findAllByType('button');
  expect(buttons.some(b => b.children.join('') === '已登记参会' && b.props.disabled)).toBe(true);
  expect(buttons.some(b => b.children.join('') === '确认是此人')).toBe(false);
});

it('共同出席单列为待核，不能把同伴姓名预填为发言人', async () => {
  const { click, input } = panel([], [], [{name:'小林', line:2, time:'00:02:31', text:'我和小林在一起。'}]);
  const text = JSON.stringify(view.toJSON());
  expect(text).toContain('共同出席待核');
  expect(text).toContain('00:02:31');
  expect(text).toContain('我和小林在一起。');
  await click('确认');
  expect(input().props.value).toBe('');
  expect(api.bindParticipant).not.toHaveBeenCalled();
});

import { expect, it, vi } from 'vitest';
import {
  projectMemory,
  replayMemory,
  type Frame,
} from '../../../src/modules/meeting-notes/memory/projection.js';
import { assessChange } from '../../../src/modules/meeting-notes/memory/change.js';

function frame(at: number, text: string): Frame {
  return {
    id: 'm' + at,
    group: 'm' + at,
    ws: 'w',
    at,
    known: at,
    turns: [{ n: 1, text, speaker: null }],
    actions: [],
    events: [],
    projects: [],
    people: [],
  };
}
function story() {
  const start = frame(1, '我会周三提交公园改造预算。');
  start.actions.push({
    id: 'a',
    text: '提交公园改造预算',
    owner: 'p',
    known: 1,
    anchors: [1],
    refs: [{ turn: 1, quote: start.turns[0].text }],
  });
  const middle = frame(2, '公园改造预算已送审，编号蓝鲸七号。');
  middle.events.push({
    id: 'a',
    rel: 'progresses',
    status: 'active',
    turn: 1,
    quote: middle.turns[0].text,
    known: 2,
  });
  const now = frame(3, '编号蓝鲸七号已经通过复核。');
  return { start, middle, now };
}
it('第三场仅有上次新编号，能沿旧汇报追到最初交付，无项目也能接续', () => {
  const { start, middle, now } = story();
  expect(projectMemory(now, [start]).items).toHaveLength(0);
  const { items } = projectMemory(now, [middle, start]);
  expect(items[0]).toMatchObject({ id: 'a', via: 'report', history: [{ meetingId: 'm2' }], sourceId: 'm1' });
  expect(items[0].current[0].text).toContain('蓝鲸七号');
});
it('按日期逐场追加，隔离同一时刻、同场副本、未来、其他工作区、晚到证据与未确认关系', () => {
  const { start, middle, now } = story();
  for (const bad of [
    { ...middle, at: 3 },
    { ...middle, at: 5 },
    { ...middle, ws: 'other' },
    { ...middle, group: now.group },
    { ...middle, known: 4 },
    { ...middle, events: [{ ...middle.events[0], known: 4 }] },
    { ...middle, events: [{ ...middle.events[0], status: 'proposed' }] },
    { ...middle, events: [{ ...middle.events[0], quote: '编造的引文' }] },
  ]) {
    expect(projectMemory(now, [start, bad]).items).toHaveLength(0);
  }
  const replay = replayMemory([now, middle, start], 'w');
  expect(replay.map((r) => r.meetingId)).toEqual(['m1', 'm2', 'm3']);
  expect(replay[0].items).toHaveLength(0);
  expect(replay[2].items).toHaveLength(1);
});
it('终态、冲突项目、无原话均不能自动接续；人员重合本身不代表关联', () => {
  const { start, middle, now } = story();
  now.people = ['p'];
  expect(projectMemory(now, [start]).items).toHaveLength(0);
  expect(
    projectMemory(now, [start, { ...middle, events: [{ ...middle.events[0], rel: 'completes' }] }]).items,
  ).toHaveLength(0);
  expect(
    projectMemory({ ...now, projects: ['x'] }, [{ ...start, projects: ['y'] }, middle]).items,
  ).toHaveLength(0);
  start.actions[0].refs = [];
  expect(projectMemory(now, [start, middle]).items).toHaveLength(0);
});
it('本场既有关系只能在对照时揭示，不改变盲召回', () => {
  const { start, middle, now } = story();
  const expected = projectMemory(now, [start, middle]);
  now.events = [{ ...middle.events[0], rel: 'completes' }];
  expect(projectMemory(now, [start, middle])).toEqual(expected);
});
it('冲突与撤回保护，重复读不放大、迟到资料不能穿越', () => {
  const { start, middle, now } = story();
  expect(projectMemory(now, [start, middle, middle])).toEqual(projectMemory(now, [start, middle]));
  expect(projectMemory(now, [start, { ...middle, projects: ['a', 'b'] }]).items).toHaveLength(0);
  expect(projectMemory(now, [{ ...start, known: 20 }, middle]).items).toHaveLength(0);
});
it('两轮独立核对变化，逐字验证旧会和本场，矛盾或伪造时拒判', async () => {
  const { start, middle, now } = story();
  const item = projectMemory(now, [start, middle]).items[0];
  const answer = {
    change: 'progresses',
    origin: { turn: 1, quote: '提交公园改造预算' },
    report: { turn: 1, quote: '编号蓝鲸七号已经通过复核' },
  };
  const ask = vi.fn().mockResolvedValue(answer);
  expect(await assessChange(item, ask)).toMatchObject(answer);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(ask.mock.calls[1][1])).not.toContain('progresses');
  for (const invalid of [
    { ...answer, report: { turn: 1, quote: '任务做完了' } },
    { ...answer, origin: answer.report },
    { ...answer, change: 'completes' },
    null,
  ]) {
    expect(
      (await assessChange(item, vi.fn().mockResolvedValueOnce(answer).mockResolvedValueOnce(invalid))).change,
    ).toBe('uncertain');
  }
});

it('在相同预算下区分仅任务检索、汇报接续和故事线线索', () => {
  const { start, middle, now } = story();
  expect(projectMemory(now, [start, middle], 8, 'actionOnly').items).toHaveLength(0);
  start.actions[0].line = 'road';
  middle.events = [];
  middle.actions = [{ ...start.actions[0], id: 'b', text: '编号蓝鲸七号已经通过复核', refs: [] }];
  expect(projectMemory(now, [start, middle]).items[0]).toMatchObject({
    via: 'storyline',
    ambiguous: true,
    history: [],
  });
});
it('单个通用短语不能把一整份无关报告拉进待核队列', () => {
  const { start } = story();
  start.actions[0].text = '园林公司提交公园改造预算并制作群众座谈日程和详细的征求意见安排';
  start.turns[0].text = start.actions[0].text;
  start.actions[0].refs = [{ turn: 1, quote: start.turns[0].text }];
  expect(projectMemory(frame(3, '征求意见安排另行通知'), [start]).items).toHaveLength(0);
});
it('证据在同一轮却指向不同动作时仍拒判', async () => {
  const { start, middle, now } = story();
  now.turns[0].text += '同时办公楼正在装修。';
  const item = projectMemory(now, [start, middle]).items[0];
  const answer = {
    change: 'progresses',
    origin: { turn: 1, quote: '提交公园改造预算' },
    report: { turn: 1, quote: '编号蓝鲸七号' },
  };
  const ask = vi
    .fn()
    .mockResolvedValueOnce(answer)
    .mockResolvedValueOnce({ ...answer, report: { turn: 1, quote: '办公楼正在装修' } });
  expect((await assessChange(item, ask)).change).toBe('uncertain');
  expect(JSON.stringify(ask.mock.calls)).not.toContain('m2');
});
it('影子开关默认关闭，读失败不把错误详情送到运行日志', async () => {
  const { shadowNote } = await import('../../../src/modules/meeting-notes/memory/shadow.js');
  const db = { query: vi.fn().mockRejectedValue(new Error('私有会议原话')) };
  try {
    vi.stubEnv('MN_BUSINESS_MEMORY_SHADOW', undefined);
    expect(await shadowNote(db, 'w', 'm', [])).toBe('');
    expect(db.query).not.toHaveBeenCalled();
    vi.stubEnv('MN_BUSINESS_MEMORY_SHADOW', '1');
    expect(await shadowNote(db, 'w', 'm', [])).toBe('，跨会记忆对照不可用');
  } finally {
    vi.unstubAllEnvs();
  }
});
it('仅一方已归项目时保留线索，禁止直接记账', () => {
  const { start, middle } = story();
  start.projects = ['p'];
  expect(projectMemory(middle, [start]).items[0]).toMatchObject({ ambiguous: true, sharedProject: false });
});

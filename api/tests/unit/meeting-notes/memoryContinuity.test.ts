import { it, expect } from 'vitest';
import { projectMemory, type Frame } from '../../../src/modules/meeting-notes/memory/projection.js';
import { memoryPacket } from '../../../src/modules/meeting-notes/memory/change.js';
import { locateReport } from '../../../src/modules/meeting-notes/memory/continuity.js';

function frame(n: number, text: string): Frame {
  return {
    id: 'meeting-' + n,
    group: 'meeting-' + n,
    ws: 'local',
    at: n,
    known: n,
    projects: ['project-one'],
    people: [],
    events: [],
    turns: [{ n: 1, speaker: null, text }],
    actions: [{ id: 'ticket-' + n, text, anchors: [1], refs: [{ turn: 1, quote: text }], known: n }],
  };
}
function series() {
  const start = frame(1, '向设计院提交河堤改造的预算。');
  const middle = frame(2, '河堤改造送审编号海棠七号。');
  const later = frame(3, '海棠七号已收到二轮意见。');
  const report = frame(4, '海棠七号已收到二轮意见，明天复核。');
  const event = {
    id: 'ticket-1',
    rel: 'progresses',
    status: 'active',
    turn: 9,
    quote: middle.turns[0].text,
    known: 2,
  };
  return { start, middle, later, report, event };
}
const get = (now: Frame, ...history: Frame[]) =>
  projectMemory(now, history, 8, 'continuous').items.find((i) => i.id === 'ticket-1');
it('按全部引文找回错轮的唯一汇报，重复出现、无引文、冲突均拒绝', () => {
  const { middle, event } = series();
  expect(locateReport(middle, [{ turn: 1, quote: '未出现的片段' }, event])).toMatchObject({
    turn: 1,
    relocated: true,
  });
  expect(locateReport(middle, [{ turn: 1, quote: '' }])).toBeUndefined();
  expect(locateReport(middle, [{ ...event, source: 'summary_conflict' }])).toBeUndefined();
  middle.turns.push({ ...middle.turns[0], n: 2 });
  expect(locateReport(middle, [event])).toBeUndefined();
  expect(locateReport(middle, [{ ...event, turn: 2 }])).toMatchObject({ turn: 2 });
});
it('保留命中本场的早期编号和最近进展，时间有序，不混入未来补录', () => {
  const { start, middle, event } = series();
  middle.events = [event];
  middle.actions = [];
  const other = [3, 4, 5, 6].map((n) => {
    const m = frame(n, '其他交付清单第' + n + '项已列明。');
    m.actions = [];
    m.events = [{ ...event, known: n, turn: 1, quote: m.turns[0].text }];
    return m;
  });
  const now = frame(7, '河堤改造送审编号海棠七号。');
  const item = get(now, start, middle, ...other)!;
  expect(item.via).toBe('report');
  expect(item.history.map((h) => h.at)).toEqual([2, 5, 6]);
  expect(item.history[0].relocated).toBe(true);
  expect(item.omittedReports).toBe(2);
  expect(get(now, start, { ...middle, events: [{ ...event, known: 10 }] })?.history ?? []).toEqual([]);
});
it('同一承诺在另一场改称，新编号能带回原话，但不能算原承诺已履约', () => {
  const { start, middle, later, report } = series();
  middle.links = [{ kind: 'same_as', from: 'ticket-2', to: 'ticket-1', known: 2 }];
  later.events = [
    { id: 'ticket-2', known: 3, status: 'active', rel: 'progresses', turn: 1, quote: later.turns[0].text },
  ];
  later.actions = [];
  const item = get(report, start, middle, later)!;
  expect(item).toMatchObject({ ambiguous: true, via: 'context', history: [] });
  expect(item.context?.map((c) => c.kind)).toEqual(['same_as', 'related_report']);
  const packet = JSON.stringify(memoryPacket(item, true));
  expect(packet).toContain('海棠七号');
  expect(packet).not.toMatch(/ticket-|meeting-|project-one/);
  for (const excluded of [
    { ws: 'other' },
    { group: report.group },
    { projects: ['x'] },
    { at: report.at },
    { links: [] },
    { links: [{ ...middle.links[0], known: 8 }] },
  ]) {
    expect(get(report, start, { ...middle, ...excluded }, later)).toBeUndefined();
  }
});
it('同线同项目只作讨论背景，隔离不同项目、同场、缺失引文和仅同人', () => {
  const { start, middle } = series();
  start.actions[0].line = middle.actions[0].line = 'river';
  const now = frame(5, start.turns[0].text);
  expect(get(now, start, middle)?.context).toMatchObject([{ kind: 'storyline', meetingId: middle.id }]);
  for (const x of [
    { projects: [] },
    { at: 1 },
    { actions: [{ ...middle.actions[0], refs: [] }] },
    { actions: [{ ...middle.actions[0], line: undefined }] },
  ]) {
    expect(get(now, start, { ...middle, ...x })?.context).toEqual([]);
  }
});
it('决策改口保留原话，后续决策不反推为任务完成，晚到、伪造证据及断链拒绝', () => {
  const { start, middle } = series();
  start.actions[0].decisionId = 'd1';
  middle.actions = [];
  middle.links = [
    { kind: 'supersedes', from: 'd2', to: 'd1', known: 2, refs: [{ turn: 1, quote: middle.turns[0].text }] },
  ];
  const now = frame(4, start.turns[0].text);
  expect(get(now, start, middle)).toMatchObject({
    ambiguous: true,
    context: [{ kind: 'supersedes', turn: 1 }],
    history: [],
  });
  for (const patch of [{ to: 'missing' }, { known: 6 }, { refs: [{ turn: 1, quote: '不在会议中的话' }] }]) {
    expect(get(now, start, { ...middle, links: [{ ...middle.links[0], ...patch }] })?.context).toEqual([]);
  }
});
it('八条预算内保留一个实际命中汇报的入口，项目例证在任务截断前去重', () => {
  const { start, middle, event } = series();
  middle.actions = [];
  middle.events = [{ ...event, turn: 1 }];
  const now = frame(15, '送审编号海棠七号已复核。');
  now.projects = [];
  const more = Array.from({ length: 10 }, (_, i) => frame(i + 3, now.turns[0].text));
  more.forEach((f) => {
    f.projects = ['another'];
  });
  const rare = frame(13, '送审编号海棠七号已复核，新版有变化。');
  rare.projects = ['third'];
  const frames = [start, middle, ...more, rare];
  const result = projectMemory(now, frames, 8, 'continuous');
  expect(result.items).toHaveLength(8);
  expect(result.items.some((x) => x.via === 'report' && x.id === 'ticket-1')).toBe(true);
  expect(result.projects?.map((x) => x.id).sort()).toEqual(['another', 'project-one', 'third']);
  expect(result.more).toBe(true);
});
it('不拿无引文的同线事项做检索，不把相互冲突的同一事项关系当作桥梁', () => {
  const { start, middle, later } = series();
  start.actions[0].line = middle.actions[0].line = 'l';
  middle.actions[0].refs = [];
  const now = frame(5, middle.turns[0].text);
  expect(get(now, start, middle)).toBeUndefined();
  const pair = series();
  pair.middle.links = [
    { from: 'ticket-2', to: 'ticket-1', known: 2, kind: 'same_as' },
    { from: 'ticket-2', to: 'ticket-3', known: 2, kind: 'same_as' },
  ];
  expect(get(now, pair.start, pair.middle, { ...later, at: 1, known: 1 })).toBeUndefined();
});
it('同一场有进展及替代决定，二者都要显示，禁止直接确认', () => {
  const { start, middle, event } = series();
  start.actions[0].decisionId = 'd1';
  middle.events = [{ ...event, turn: 1 }];
  middle.links = [
    { kind: 'supersedes', from: 'd2', to: 'd1', known: 2, refs: [{ turn: 1, quote: middle.turns[0].text }] },
  ];
  const now = frame(5, start.turns[0].text);
  expect(get(now, start, middle)).toMatchObject({
    history: [{ turn: 1 }],
    context: [{ kind: 'supersedes' }],
    ambiguous: true,
  });
});
it('决定已被取代但引文缺失，保留阻断信号，不允许把旧决定视为仍有效', () => {
  const { start, middle } = series();
  start.actions[0].decisionId = 'd1';
  middle.links = [{ kind: 'supersedes', from: 'd2', to: 'd1', known: 2, refs: [] }];
  expect(get(frame(6, start.turns[0].text), start, middle)).toMatchObject({
    decisionReplaced: true,
    ambiguous: true,
    context: [],
  });
});
it('重复会议保留较晚版本后，仍按实际日期在原承诺之后读取汇报', () => {
  const { start, middle, event } = series();
  const copy = { ...frame(0, '相同会议的早期副本'), group: middle.group };
  middle.events = [{ ...event, turn: 1 }];
  middle.actions = [];
  expect(get(frame(5, start.turns[0].text), start, middle, copy)?.history).toMatchObject([
    { meetingId: middle.id },
  ]);
});

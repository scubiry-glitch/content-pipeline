import { it, expect } from 'vitest';
import {
  restoreSplit,
  diagnoseRelations,
  holdout,
  stageWindows,
} from '../../../src/modules/meeting-notes/memory/relationReplay.js';
import type { Frame } from '../../../src/modules/meeting-notes/memory/projection.js';
import { scanMeeting } from '../../../src/modules/meeting-notes/memory/relationReplay.js';

function frame(n: number): Frame {
  const text = '向档案馆提交旧桥夜景灯光图纸。';
  return {
    id: 'm' + n,
    group: 'm' + n,
    ws: 'w',
    known: n,
    at: n,
    turns: [{ n: 1, speaker: null, text }],
    actions: [{ id: 'a' + n, known: n, text, anchors: [1], refs: [{ turn: 1, quote: text }] }],
    events: [],
    people: [],
    projects: [],
  };
}
function split() {
  const a = frame(1);
  a.actions[0].anchors = [1, 2];
  a.turns = [
    { n: 1, speaker: null, text: '上次说的。向档案馆提交旧桥' },
    { n: 2, speaker: null, text: '夜景灯光图纸。下一个。' },
  ];
  return a;
}
it('只在两个原锚点唯一跨段时恢复两段逐字证据，不改写原记录', () => {
  const a = split();
  const out = restoreSplit(a);
  expect(out.actions[0].refs).toEqual([
    { turn: 1, quote: '向档案馆提交旧桥' },
    { turn: 2, quote: '夜景灯光图纸。' },
  ]);
  expect(a.actions[0].refs).toHaveLength(1);
  for (const alt of [
    { turns: a.turns.map((t) => ({ ...t, speaker: 'p' + t.n })) },
    { turns: [...a.turns, { ...a.turns[0], n: 3, text: a.actions[0].text }] },
    { actions: [{ ...a.actions[0], anchors: [1, 3] }] },
    {
      actions: [
        { ...a.actions[0], refs: [{ turn: 1, quote: a.actions[0].text, source: 'summary_conflict' }] },
      ],
    },
  ])
    expect(restoreSplit({ ...a, ...alt }).actions[0].refs).toHaveLength(1);
});
it('先冻结候选再读取关系。证据、项目冲突、未标注和时间缺口分开统计', () => {
  const a = split(),
    b = frame(2),
    c = frame(3);
  b.events = [
    {
      id: 'a1',
      rel: 'progresses',
      status: 'active',
      known: 2,
      turn: 1,
      quote: b.turns[0].text,
      refs: [{ turn: 1, quote: b.turns[0].text }],
    },
  ];
  c.events = b.events;
  c.projects = ['y'];
  a.projects = ['x'];
  const r = diagnoseRelations([a, b, c, { ...frame(4), ws: 'else' }], 'w');
  expect(r).toMatchObject({
    meetings: 3,
    refs: 2,
    repaired: 1,
    before: { hits: 0 },
    after: { hits: 1, paired: 1 },
    conflicts: 1,
  });
  expect(JSON.stringify(r)).not.toContain('旧桥');
  expect(diagnoseRelations([a, b, c], 'w', () => [])).toMatchObject({ unavailable: 3, refs: 0 });
});
it('按来源窗口回到本场，未抽出任务的原文也能入选，不用关系引文定位', () => {
  const a = frame(1),
    b = frame(2);
  b.actions = [];
  const passages = stageWindows(b);
  expect(passages.some((p) => p.text === a.turns[0].text)).toBe(true);
  expect(
    stageWindows({
      ...b,
      events: [{ id: 'a1', status: 'active', known: 4, rel: 'progresses', turn: 9, quote: '伪造引用' }],
    }),
  ).toEqual(passages);
});
it('盲题与诊断按原任务和同场组隔离，不重复取同一原任务', () => {
  const frames = Array.from({ length: 8 }, (_, i) => frame(i + 1));
  for (const m of frames) m.actions[0].text += m.id;
  frames[2].events = [
    { id: 'a1', status: 'active', rel: 'progresses', known: 3, turn: 1, quote: '旧桥夜景灯光' },
  ];
  const picked = holdout(frames, 'w');
  expect(picked.length).toBeGreaterThan(0);
  const keys = picked.flatMap((x) => x.ids);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys).not.toContain('a1');
  expect(picked.some((x) => x.meetingId === 'm3')).toBe(false);
});
it('同一事项的改称与原会副本不能作为独立盲题的选项', () => {
  const frames = Array.from({ length: 10 }, (_, i) => frame(i + 1));
  frames[1].links = [{ from: 'a2', to: 'a1', kind: 'same_as', known: 2 }];
  frames[2].events = [
    { id: 'a1', status: 'active', rel: 'progresses', known: 3, turn: 1, quote: '旧桥夜景灯光' },
  ];
  frames[3].group = frames[0].group;
  const keys = holdout(frames, 'w').flatMap((x) => x.ids);
  for (const k of ['a1', 'a2', 'a4']) expect(keys).not.toContain(k);
});
it('全文先选片段再核对，不能将已有关直接透露给模型，短句定位回原轮', async () => {
  const a = frame(1),
    b = frame(2);
  b.events = [
    {
      id: 'a1',
      status: 'active',
      known: 2,
      rel: 'progresses',
      turn: 1,
      quote: b.turns[0].text,
      refs: [{ turn: 1, quote: b.turns[0].text }],
    },
  ];
  const ask = async (_: string, p: any) => {
    expect(JSON.stringify(p)).not.toMatch(/m1|a1|progresses/);
    if (p.sentences) {
      expect(Object.keys(p)).toEqual(['sentences']);
      return { facts: [1] };
    }
    return { judgments: [{ fact: 1, target: 1, change: 'progresses', limit: 'none' }] };
  };
  const r = await scanMeeting(b, [a], ask);
  expect(r).toMatchObject({ refs: 1, candidates: 1, located: 1, paired: 1, proposals: 1 });
  expect(JSON.stringify(r)).not.toContain('旧桥');
});

import { expect, it } from 'vitest';
import {
  buildEvolution,
  type EvolutionEvent,
} from '../../../src/modules/content-library/views/storylineEvolution.js';

const events: EvolutionEvent[] = Array.from({ length: 393 }, (_, i) => ({
  key: 'e' + i,
  title: '讨论 ' + i,
  kind: 'discussion',
  at: new Date(Date.UTC(2026, 0, Math.floor(i / 9) + 1)).toISOString(),
}));
const steps = Array.from(new Set(events.map((e) => e.at!)), (at) => ({
  at,
  eventIds: events.filter((e) => e.at === at).map((e) => e.key),
}));
const change = {
  from: 'e180',
  to: 'e0',
  rel: 'supersedes',
  meetingId: 'm',
  at: steps[20].at,
  turn: 9,
  cross: true,
  status: 'active' as const,
};

it('大图压缩为有序阶段，保留所有原始成员，同一时刻不被拆开，转折优先', () => {
  const input = [...events, { ...events[0], key: 'unknown', at: null }];
  const model = buildEvolution(input, steps, [change]);
  const dated = model.phases.filter((p) => p.start);
  expect(dated.map((p) => p.start)).toEqual([steps[0].at, steps[20].at]);
  expect(dated[1].reason).toBe('决定更替');
  expect(model.phases.flatMap((p) => p.ids)).toEqual(input.map((m) => m.key));
  for (const step of steps) expect(dated.some((p) => step.eventIds.every((id) => p.ids.includes(id)))).toBe(true);
  expect(model.spine).toEqual(['e0', 'e180']);
  expect(model.phases.find((p) => p.ids.includes('e180'))?.lead).toBe('e180');
  expect(model.phases.flatMap((p) => p.highlights)).toContain('e0');
  expect(model.phases.every((p) => p.highlights.length <= 9)).toBe(true);
  expect(model.phases.at(-1)?.start).toBeNull();
  expect(buildEvolution(input, steps, [change])).toEqual(model);
});

it('只采用当前可见、有效且有原话位置的关系。独立汇报保留证据，不造新节点', () => {
  const report = { ...change, from: undefined, rel: 'completes' };
  const result = buildEvolution(events, steps, [
    change,
    change,
    report,
    { ...change, from: 'other' },
    { ...change, status: 'proposed' },
    { ...change, status: 'clue' },
    { ...change, turn: undefined },
  ]);
  expect(result.links).toHaveLength(2);
  expect(result.links).toContainEqual(expect.objectContaining({ rel: 'completes', turn: 9 }));
  expect(result.phases.flatMap((p) => p.ids)).toHaveLength(events.length);
  expect(buildEvolution(events.slice(1), steps, [change]).links).toEqual([]);
});

it('增量后无需配置即可重算，有决议与冲突的节点优于重复汇报', () => {
  const batch = events.slice(0, 9).map((e, i) => ({ ...e, signalType: i === 6 ? 'decision' : undefined }));
  const first = buildEvolution(batch, steps.slice(0, 1), []);
  expect(first.phases[0].lead).toBe('e6');
  const next = buildEvolution([...batch, events[9]], steps.slice(0, 2), []);
  expect(next.phases.flatMap((p) => p.ids)).toHaveLength(10);
  expect(first.phases.flatMap((p) => p.ids)).toHaveLength(9);
});

it('时间跨度和重复议程不切段，真实更替不限段数，追加不改已有阶段标识', () => {
  expect(buildEvolution(events, steps, []).phases).toHaveLength(1);
  const edges = steps
    .slice(1, 12)
    .map((s, i) => ({ ...change, at: s.at, from: s.eventIds[0], to: steps[i].eventIds[0] }));
  const initial = buildEvolution(events.slice(0, 108), steps.slice(0, 12), edges);
  expect(initial.phases).toHaveLength(12);
  expect(buildEvolution(events, steps, edges).phases.map((p) => p.id)).toEqual(initial.phases.map((p) => p.id));
});

it('从讨论到决定、执行，独立履约汇报按汇报日归段，优先有上下游的决策', () => {
  const batch = events
    .slice(0, 45)
    .map((e, i) => ({ ...e, signalType: i === 9 ? 'decision' : i === 18 ? 'commitment' : undefined }));
  const map = buildEvolution(batch, steps, [
    { ...change, from: 'e0', to: 'e9', rel: 'underpins', cross: false, at: steps[1].at },
    { ...change, from: 'e18', to: 'e9', rel: 'implements', cross: false, at: steps[2].at },
    { ...change, from: undefined, to: 'e18', rel: 'completes', at: steps[3].at },
  ]);
  expect(map.phases.map((p) => p.reason)).toEqual(['起点', '形成决定', '进入执行', '履约完成']);
  expect(map.phases[1].lead).toBe('e9');
  expect(map.focus).toBe('e9');
  expect(map.phases[3].start).toBe(steps[3].at);
  expect(buildEvolution(batch, steps, [{ ...change, meetingId: '' }]).links).toEqual([]);
});

it('承诺和实际进展分开，单纯重申不切段，汇报没有目标时不编造履约', () => {
  const batch = events
    .slice(0, 36)
    .map((e, i) => ({ ...e, signalType: i === 0 || i === 18 ? 'decision' : i === 9 ? 'commitment' : undefined }));
  const map = buildEvolution(batch, steps, [
    { ...change, from: 'e18', to: 'e0', rel: 'reaffirms', at: steps[2].at },
    { ...change, from: undefined, to: 'e9', rel: 'progresses', at: steps[3].at },
    { ...change, from: undefined, to: 'missing', rel: 'completes', at: steps[3].at },
  ]);
  expect(map.phases.map((p) => p.reason)).toEqual(['形成决定', '明确承诺', '汇报进展']);
  expect(map.links.map((e) => [e.origin, e.destination])).toEqual([
    ['e0', 'e18'],
    ['e9', undefined],
  ]);
});

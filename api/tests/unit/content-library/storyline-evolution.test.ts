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
  expect(dated.length).toBeGreaterThanOrEqual(5);
  expect(dated.length).toBeLessThanOrEqual(9);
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

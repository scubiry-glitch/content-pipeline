import { describe, expect, it } from 'vitest';
import { classifyDomain, inferLineCausality, type CausalEvent } from '../../../src/modules/content-library/storylines/causality.js';

const ev = (id: string, role: string, at: string | null, sourceId = id): CausalEvent => ({ id, role, at, sourceId });
const d = (day: string) => `2026-${day}T00:00:00.000Z`;

describe('线内时序因果', () => {
  it('按时间排成步骤，相邻步骤连边，边类型由目标角色决定，带间隔天数', () => {
    const r = inferLineCausality([
      ev('e3', 'decision', d('11-20')),
      ev('e1', 'birth', d('10-01')),
      ev('e2', 'mention', d('11-01')),
      ev('e4', 'death', d('11-20')),
    ]);
    expect(r.steps.map((s) => s.eventIds)).toEqual([['e1'], ['e2'], ['e3', 'e4']]);
    expect(r.edges.map((e) => `${e.from}->${e.to}:${e.kind}:${e.lagDays}`)).toEqual([
      'e1->e2:raised_again:31',
      'e2->e3:led_to_decision:19',
      'e2->e4:closed:19',
    ]);
    expect(r.span).toEqual({ start: d('10-01'), end: d('11-20') });
  });

  it('同一时刻的事件视为同时，彼此不连边', () => {
    const r = inferLineCausality([ev('a', 'mention', d('10-01')), ev('b', 'decision', d('10-01'))]);
    expect(r.steps).toHaveLength(1);
    expect(r.edges).toEqual([]);
  });

  it('12 小时内的事件（如会议与随后导入的纪要）算同一步，不连边；窗口可调', () => {
    const events = [ev('mtg', 'birth', '2026-04-27T10:09:00.000Z'), ev('minutes', 'birth', '2026-04-27T10:20:34.000Z'),
      ev('next', 'mention', '2026-05-10T09:00:00.000Z')];
    const r = inferLineCausality(events);
    expect(r.steps.map((s) => s.eventIds)).toEqual([['minutes', 'mtg'], ['next']]);
    expect(r.edges.map((e) => `${e.from}->${e.to}`)).toEqual(['minutes->next', 'mtg->next']);
    expect(inferLineCausality(events, 0).edges.map((e) => `${e.from}->${e.to}`)).toEqual(["mtg->minutes", "minutes->next"]);
  });

  it('没有时间的事件不参与推断；输入顺序不影响结果', () => {
    const events = [ev('x', 'mention', null), ev('a', 'birth', d('10-01')), ev('b', 'mention', d('10-05'))];
    const r = inferLineCausality(events);
    expect(r.undated).toEqual(['x']);
    expect(r.edges).toHaveLength(1);
    expect(inferLineCausality([...events].reverse())).toEqual(r);
  });
});

describe('链式域 / 并列域', () => {
  const line = (id: string, start: string | null, end?: string) =>
    ({ id, label: id, span: start ? { start: d(start), end: d(end ?? start) } : null });

  it('前后交接 → 链式域，给出交接边', () => {
    const r = classifyDomain([line('L2', '10-20', '11-10'), line('L1', '10-01', '10-18'), line('L3', '11-12', '12-01')]);
    expect(r.shape).toBe('chain');
    expect(r.lines.map((l) => l.id)).toEqual(['L1', 'L2', 'L3']);
    expect(r.handoffs.map((h) => `${h.from}->${h.to}:${h.gapDays}`)).toEqual(['L1->L2:2', 'L2->L3:2']);
  });

  it('容差内的短暂交叠仍算链式', () => {
    expect(classifyDomain([line('A', '10-01', '10-20'), line('B', '10-15', '11-10')]).shape).toBe('chain');
    expect(classifyDomain([line('A', '10-01', '10-20'), line('B', '10-15', '11-10')], 2).shape).toBe('parallel');
  });

  it('同时推进 → 并列域，不给交接边', () => {
    const r = classifyDomain([line('A', '10-01', '12-01'), line('B', '10-05', '11-30'), line('C', '10-10', '11-20')]);
    expect(r.shape).toBe('parallel');
    expect(r.overlapRatio).toBe(1);
    expect(r.handoffs).toEqual([]);
  });

  it('部分交叠 → mixed；单线 / 无时间', () => {
    const r = classifyDomain([line('A', '10-01', '11-01'), line('B', '10-10', '10-25'), line('C', '12-01', '12-10'), line('D', '12-20', '12-25')]);
    expect(r.shape).toBe('mixed');
    expect(r.overlapRatio).toBeLessThan(0.5);
    expect(classifyDomain([line('A', '10-01', '10-09')]).shape).toBe('single');
    const empty = classifyDomain([line('A', null)]);
    expect(empty.shape).toBe('empty');
    expect(empty.undatedLines).toEqual(['A']);
  });

  it('只有一个时间点的线不参与判定（避免把互不相关的单点议题误判成链式）', () => {
    const r = classifyDomain([line('P1', '10-01'), line('P2', '10-05'), line('P3', '10-09')]);
    expect(r.shape).toBe('insufficient');
    expect(r.pointLines).toEqual(['P1', 'P2', 'P3']);
    expect(r.handoffs).toEqual([]);
    const mixed = classifyDomain([line('P1', '10-01'), line('A', '10-01', '10-20'), line('B', '10-25', '11-01')]);
    expect(mixed.shape).toBe('chain');
    expect(mixed.lines.map((l) => l.id)).toEqual(['A', 'B']);
    expect(mixed.pointLines).toEqual(['P1']);
  });
});

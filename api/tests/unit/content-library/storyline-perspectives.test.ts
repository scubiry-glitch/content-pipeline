import { expect, it } from 'vitest';
import { perspectives, type Track } from '../../../src/modules/content-library/storylines/perspectives.js';
import type { BusinessEdge } from '../../../src/modules/meeting-notes/index.js';
const now = new Date('2026-05-01');
const fact = (id: string, family = id, kind = 'decision') => ({
  id: kind + ':' + id,
  family,
  meetingId: family,
  turn: 1,
  project: 'p',
  kind,
  state: 'current',
  text: '同名议题的事实' + id,
});
const line = (key: string, attributes: Partial<Track> = {}): Track => ({
  key,
  label: '同名议题',
  lastAt: '2026-04-20',
  facts: [fact(key)],
  ...attributes,
});
const edge = (from: string, to: string, attrs: Partial<BusinessEdge> = {}): BusinessEdge => ({
  from: 'decision:' + from,
  to: 'decision:' + to,
  meetingId: from,
  rel: 'based_on',
  cross: true,
  at: '2026-04-23',
  status: 'active',
  turn: 3,
  ...attrs,
});
const a = line('a', { indexed: true }),
  b = line('b'),
  c = line('c');
const run = (lines: Track[], edges: BusinessEdge[] = []) => perspectives(lines, edges, now);
it('同一索引可出现在发现，跨线关系双向可追，原键、成员和索引不随新线改变', () => {
  const result = run([b, a], [edge('b', 'a')]);
  expect(result.get('a')).toMatchObject({
    indexed: true,
    quality: 'change',
    related: [{ key: 'b', direction: 'next', turn: 3 }],
  });
  expect(result.get('b')).toMatchObject({
    indexed: false,
    quality: 'change',
    related: [{ key: 'a', direction: 'prior', rel: 'based_on' }],
  });
  expect(result).toEqual(run([a, b], [edge('b', 'a'), edge('b', 'a')]));
  expect(run([a, b]).get('a')).toMatchObject({ indexed: true, quality: 'lead', related: [] });
  expect(a.facts).toHaveLength(1);
});
it('多角度保留不同的直接来源，不把链条和同名推成归属', () => {
  const m = run([a, b, c, line('d')], [edge('b', 'a'), edge('b', 'c'), edge('d', 'b')]);
  expect(
    m
      .get('b')!
      .related.map((r) => r.key)
      .sort(),
  ).toEqual(['a', 'c', 'd']);
  expect(m.get('d')!.related.map((r) => r.key)).toEqual(['b']);
  expect(run([b, c]).get('b')?.quality).toBe('lead');
});
it('不完整、同场副本、不可见、冲突或提议关系不能作为发展依据', () => {
  for (const e of [
    edge('b', 'a', { status: 'proposed' }),
    edge('b', 'a', { turn: undefined }),
    edge('b', 'a', { status: 'clue' }),
    edge('missing', 'a'),
    edge('b', 'a', { rel: 'unknown' }),
  ])
    expect(run([a, b], [e]).get('a')?.quality).toBe('lead');
  expect(perspectives([a, b], [edge('b', 'a')], now, new Map([['b', 'a']])).get('a')?.quality).toBe('lead');
  expect(
    run([a, line('b', { facts: [{ ...fact('b'), project: 'other' }] })], [edge('b', 'a')]).get('b')?.quality,
  ).toBe('lead');
  expect(run([a, { ...b, archived: true }], [edge('b', 'a')]).get('a')?.quality).toBe('lead');
});
it('不同会议的独立工作为持续讨论；仅重复文字、同场、副本和泛化问题留在线索', () => {
  const quality = (facts: Track['facts']) => run([line('x', { facts })]).get('x')?.quality;
  expect(quality([fact('a'), fact('b')])).toBe('recurring');
  expect(quality([fact('a'), fact('b', 'a')])).toBe('lead');
  expect(quality([fact('a'), { ...fact('a', 'b'), id: 'decision:b' }])).toBe('lead');
  expect(quality([fact('a'), fact('b', 'b', 'question')])).toBe('lead');
  expect(quality([fact('a'), { ...fact('b'), project: 'q' }])).toBe('lead');
});
it('纯汇报、反证与更替可揭示新变化，不依赖首次建立索引；履约与生命周期单独判定', () => {
  const action = fact('b', 'b', 'commitment');
  const stalled = line('b', { facts: [action], lastAt: '2025-01-01' });
  const progress = edge('z', 'b', { from: undefined, to: action.id, rel: 'progresses' });
  expect(run([stalled]).get('b')?.phase).toBe('stalled');
  expect(run([stalled], [progress]).get('b')).toMatchObject({
    phase: 'active',
    quality: 'change',
    event: { rel: 'progresses', turn: 3 },
  });
  const done = { ...action, state: 'done' };
  expect(run([{ ...stalled, facts: [done] }]).get('b')?.phase).toBe('completed');
  expect(run([{ ...stalled, facts: [{ ...done, state: 'cancelled' }] }]).get('b')?.phase).toBe('history');
  expect(run([{ ...stalled, archived: true }], [progress]).get('b')?.phase).toBe('history');
  expect(run([line('b', { facts: [done, fact('new', 'z', 'commitment')] })]).get('b')?.phase).toBe('active');
  const assumption = fact('h', 'h', 'assumption');
  expect(
    run([line('h', { facts: [assumption] })], [{ ...progress, to: assumption.id, rel: 'falsifies' }]).get('h')
      ?.quality,
  ).toBe('change');
});
it('同一事实被两个索引引用时不虚构索引间关系', () => {
  const snapshot = run([a, { ...a, key: 'other' }, b], [edge('b', 'a')]);
  expect(snapshot.get('b')!.related).toHaveLength(0);
  expect(snapshot.get('a')!.quality).toBe('change');
});

it('同项目的两项决定没有共同工作对象时不升级，同一明确议程能佐证不同表述', () => {
  const facts = [
    { ...fact('a'), text: '明天领取批文' },
    { ...fact('b'), text: '调整座次' },
  ];
  expect(run([line('x', { facts })]).get('x')?.quality).toBe('lead');
  expect(
    run([line('x', { facts: facts.map((f) => ({ ...f, agenda: '东桥联合验收整改' })) })]).get('x')?.quality,
  ).toBe('recurring');
});

it('持续讨论可回查两场不同原话，未锚定的反复提及不能成为可验证发现', () => {
  const facts = [
    { ...fact('a'), meetingId: 'a', turn: 2 },
    { ...fact('b'), meetingId: 'b', turn: 5 },
  ];
  const evidence = run([line('x', { facts })]).get('x');
  expect(evidence?.examples).toEqual([
    { meetingId: 'a', turn: 2 },
    { meetingId: 'b', turn: 5 },
  ]);
  expect(run([line('x', { facts: [facts[0], { ...facts[1], turn: undefined }] })]).get('x')?.quality).toBe(
    'lead',
  );
});

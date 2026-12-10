import { expect, it } from 'vitest';
import type { AggregateLine, Evidence } from '../../../src/modules/content-library/storylines/aggregation.js';
import { applyDecisions } from '../../../src/modules/content-library/storylines/editorial.js';
import type { RoutingCandidate } from '../../../src/modules/content-library/storylines/ruleRouting.js';

const doc = (id: string): Evidence => ({ kind: 'document', id, title: id, at: null, subjects: ['梁斌'] });
const line = (key: string, ids: string[], fixed = false): AggregateLine => ({
  key,
  topicId: 't',
  label: '数智化',
  subjects: ['S'],
  fixed,
  members: ids.map((id) => ({ node: doc(id), origins: [key] })),
});
const visible = new Map<string, RoutingCandidate>(
  ['d1', 'd2', 'd3'].map((id) => [JSON.stringify(["document", id]), { ...doc(id), kind: 'document' } as RoutingCandidate]),
);

it('把一条线的成员全部人工移入另一条线后，空线不再出现；本来为空的线保留', () => {
  const lines = [line('route:a', ['d1', 'd2'], true), line('agg:b', ['d3']), line('route:reserved', [], true)];
  const { lines: out } = applyDecisions(lines, [], [
    { key: 'route:a', kind: 'document', id: 'd3', included: true },
    { key: 'agg:b', kind: 'document', id: 'd3', included: false },
  ], visible);
  expect(out.map((l) => l.key)).toEqual(['route:a', 'route:reserved']);
  expect(out[0].members.map((m) => m.node.id)).toEqual(['d1', 'd2', 'd3']);
});

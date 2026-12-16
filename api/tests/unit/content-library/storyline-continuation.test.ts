import { expect, it } from 'vitest';
import {
  planSubjectRoutes,
  type ConfirmedRoute,
  type RoutingCandidate,
} from '../../../src/modules/content-library/storylines/ruleRouting.js';
const route = (id: string, label: string): ConfirmedRoute => ({
  id,
  label,
  topicId: id,
  subjectId: id,
  subjectsAny: [id],
  matchAny: [label],
  signal: 'high',
  priority: 10,
  continuous: true,
});
const finance = route('finance', '付款周期'),
  audit = route('audit', '账单复核');
const item = (title: string): RoutingCandidate => ({
  title,
  id: 'q1',
  kind: 'meeting_question',
  subjects: ['finance', 'audit'],
  at: null,
});
function hits(title: string, rules = [finance, audit]) {
  const node = item(title);
  return planSubjectRoutes(rules, [node, node]).changed.flatMap((s) =>
    s.lines.map((l) => [l.route.id, l.nodes.length]),
  );
}
it('换词接续已知议题，保留主题边界和排除词', () => {
  expect(hits('货款到账时间能否提前')).toEqual([['finance', 1]]);
  expect(hits('货款到账时间能否提前', [{ ...finance, excludeAny: ['提前'] }])).toEqual([]);
  expect(hits('货款到账时间能否提前', [{ ...finance, subjectsAny: ['missing'] }])).toEqual([]);
  expect(hits('货款到账时间能否提前', [{ ...finance, continuous: false }])).toEqual([]);
});
it('独立主体可同时命中，同主体竞争保持优先级，修订后重算', () => {
  expect(hits('付款周期与账单复核')).toEqual([
    ['audit', 1],
    ['finance', 1],
  ]);
  expect(hits('付款周期与账单复核', [finance, { ...audit, subjectId: 'finance', priority: 20 }])).toEqual([
    ['audit', 1],
  ]);
  expect(hits('验收设备')).toEqual([]);
});

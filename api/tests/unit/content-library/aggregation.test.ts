import { expect, it } from 'vitest';
import {
  deriveIssueLines,
  projectAggregation,
  groupConcepts,
  splitLargeLines,
  collectFragments,
  mergeCrossSubject,
  mergeContained,
  splitGenericLines,
  verifyCoverage,
  type AggregateLine,
  type Catalog,
  type Evidence,
  type Issue,
} from '../../../src/modules/content-library/storylines/aggregation.js';

const issue = (id: string, label: string, aliases: string[] = []): Issue => ({ id, label, aliases, groups: [] });
const catalog: Catalog = {
  subjects: [
    { id: 'A', name: '甲方' },
    { id: 'B', name: '乙方' },
  ],
  issues: [
    {
      ...issue('loan', '住房贷款', ['房贷']),
      groups: [
        { id: 'g', name: '住房', axis: 'knowledge' },
        { id: 'p', name: '住房项目', axis: 'projects' },
      ],
    },
    issue('rent', '租赁'),
    issue('dump', '综合'),
  ],
};
function node(id: string, title = '甲方房贷', facets: string[] = []): Evidence {
  return { kind: 'document', id, title, at: null, subjects: ['甲方'], facets };
}
function line(key: string, nodes: Evidence[], props: Partial<AggregateLine> = {}): AggregateLine {
  return {
    key,
    topicId: 'loan',
    label: '住房贷款',
    subjects: ['A'],
    fixed: false,
    members: nodes.map((n) => ({ node: n, origins: [key] })),
    ...props,
  };
}
const many = Array.from({ length: 17 }, (_, i) =>
  node(String(i), '甲方房贷', i < 8 ? ['上海'] : i < 16 ? ['北京'] : []),
);
it('议题只来自确认的规范名或唯一别名；显式路由优先，多议题成员与待核对项均可追溯', () => {
  const input = [
    node('a', '甲方房贷与租赁'),
    node('b', '整体推进'),
    { ...node('c'), subjects: [] },
    node('fixed'),
  ];
  const { lines, review } = deriveIssueLines(input, catalog, [line('route', [input[3]], { fixed: true })]);
  expect(lines).toHaveLength(3);
  expect(
    lines
      .filter((l) => !l.fixed)
      .map((l) => l.topicId)
      .sort(),
  ).toEqual(['loan', 'rent']);
  expect(review.map((r) => r.id).sort()).toEqual(['b', 'c']);
  const ambiguous = { ...catalog, issues: [...catalog.issues, issue('other', '别的议题', ['房贷'])] };
  expect(deriveIssueLines([node('x')], ambiguous, []).lines).toHaveLength(0);
});
it('超过十五份后需要两个各含三份证据的子题，多维成员、无标签成员和固定大线完整保留', () => {
  const input = line('big', many);
  const pieces = splitLargeLines([input]);
  expect(pieces.map((l) => l.members.length).sort((a, b) => a - b)).toEqual([1, 8, 8]);
  expect(splitLargeLines([line('boundary', many.slice(0, 15))])).toHaveLength(1);
  expect(
    splitLargeLines([
      line(
        'unbalanced',
        many.map((n, i) => ({ ...n, facets: [i < 2 ? '小' : '大'] })),
      ),
    ]),
  ).toHaveLength(1);
  expect(splitLargeLines([{ ...input, fixed: true }])).toEqual([{ ...input, fixed: true }]);
  const multi = { ...many[0], facets: ['北京', '上海'] };
  expect(
    splitLargeLines([line('big', [multi, ...many.slice(1)])]).filter((l) =>
      l.members.some((m) => m.node.id === '0'),
    ),
  ).toHaveLength(2);
  verifyCoverage([input], pieces, []);
});
it('碎线收进同主体同议题的具体母线；高信号、固定和异议题的碎线保留', () => {
  const parent = line('parent', many.slice(0, 4));
  const thin = line('thin', [node('new')]);
  expect(collectFragments([thin, parent]).map((l) => l.members.length)).toEqual([5]);
  for (const different of [
    { ...thin, topicId: 'rent' },
    { ...thin, fixed: true },
    line('high', [{ ...node('h'), signalTier: 'high' }]),
  ]) {
    expect(collectFragments([different, parent])).toHaveLength(2);
  }
});
it('同一确认议题拆出的跨主体同主题收敛，保留每份来源与原线标识；同名异义保持独立', () => {
  const a = line('a', [node('1')], { facet: '上海' });
  const b = line('b', [{ ...node('1'), kind: 'discussion' }, node('2')], { subjects: ['B'], facet: '上海' });
  const [merged] = mergeCrossSubject([b, a]);
  expect(merged.subjects).toEqual(['A', 'B']);
  expect(merged.members).toHaveLength(3);
  verifyCoverage([a, b], [merged], []);
  expect(mergeCrossSubject([a, { ...b, topicId: 'other' }])).toHaveLength(2);
});
it('同主体同议题、相同或包含的非固定成员集去重，独立维度、手工线及异议题保留', () => {
  const a = line('a', [node('1'), node('2')]),
    b = line('b', [node('1')]),
    c = line('c', [node('2'), node('1')]);
  const output = mergeContained([b, c, a]);
  expect(output).toHaveLength(1);
  expect(output[0].members.find((m) => m.node.id === '1')?.origins).toEqual(['a', 'b', 'c']);
  expect(
    mergeContained([a, { ...b, facet: '上海' }, { ...c, fixed: true }, { ...b, key: 'd', topicId: 'rent' }]),
  ).toHaveLength(4);
});
it('综合桶按具体议题分流，无法判定的证据逐项待核，概念沿所有有效挂载归组', () => {
  const dump = line('d', [node('1'), node('2', '甲方租赁'), node('3', '综合')], {
    label: '整体推进',
    topicId: 'dump',
  });
  const { lines, review } = splitGenericLines([dump], catalog);
  expect(lines.map((l) => l.topicId).sort()).toEqual(['loan', 'rent']);
  expect(review).toEqual([expect.objectContaining({ id: '3', origins: ['d'] })]);
  expect(
    groupConcepts(lines, catalog)
      .map((g) => g.id)
      .sort(),
  ).toEqual(['g', 'p', 'rent']);
  verifyCoverage([dump], lines, review);
  expect(() => verifyCoverage([dump], lines, [])).toThrow();
});
it('全流程乱序一致，外层护栏逐个核对带来源类型的证据和固定线', () => {
  const a = line('big', many),
    b = line('fixed', [node('0')], { fixed: true });
  const x = projectAggregation([a, b], catalog, []);
  expect(projectAggregation([{ ...b }, { ...a, members: [...a.members].reverse() }], catalog, [])).toEqual(x);
  expect(() => verifyCoverage([b], [{ ...b, label: '已更名' }], [])).toThrow();
  expect(() =>
    verifyCoverage([b], [line('fixed', [{ ...node('0'), kind: 'discussion' }], { fixed: true })], []),
  ).toThrow();
});

it('旧格式带主体前缀的综合桶照常分流，无具体母线时同议题碎线也能收敛', () => {
  const dump = line('old', [node('x')], { label: '[甲方] 综合', topicId: 'dump' });
  expect(splitGenericLines([dump], catalog).lines[0].topicId).toBe('loan');
  expect(collectFragments([line('a', [node('1')]), line('b', [node('2')])])).toHaveLength(1);
});

it('多项目冲突保留待审来源，注册表同名议题不能自动认领，人工线仍优先', () => {
  const ambiguous = { ...node('conflict'), kind: 'meeting_question' as const, projectConflict: true };
  const review = deriveIssueLines([ambiguous], catalog, []);
  expect(review.lines).toEqual([]);
  expect(review.review.map((n) => n.id)).toEqual(['conflict']);
  const manual = line('reviewed', [ambiguous], { fixed: true });
  expect(deriveIssueLines([ambiguous], catalog, [manual]).lines.map((l) => l.key)).toEqual(['reviewed']);
});

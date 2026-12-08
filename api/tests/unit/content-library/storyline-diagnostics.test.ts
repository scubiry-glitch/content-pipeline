import { expect, it } from 'vitest';
import {
  contentFitness,
  diagnoseGrowth,
  gateSignals,
  lineSignal,
  type DiagnosticLine,
  type DiagnosticRoute,
} from '../../../src/modules/content-library/storylines/diagnostics.js';
import { evaluateDimension, QC_DIMENSIONS } from '../../../src/modules/content-library/qc/dimensions.js';
import type { RoutingCandidate } from '../../../src/modules/content-library/storylines/ruleRouting.js';

const now = new Date('2026-12-08T00:00:00Z');
const node = (id: string, parts: Partial<RoutingCandidate> = {}): RoutingCandidate => ({
  id,
  kind: 'document',
  title: id,
  subjects: ['甲方'],
  at: '2026-08-01',
  signalTier: 'medium',
  ...parts,
});
const members = (n: number, tier = 'medium') =>
  Array.from({ length: n }, (_, i) => node(String(i), { signalTier: tier }));
const line = (key: string, extra: Partial<DiagnosticLine> = {}): DiagnosticLine => ({
  key,
  label: key,
  topicId: key,
  subjects: ['a'],
  groupIds: [],
  archived: false,
  members: members(3),
  ...extra,
});
const route: DiagnosticRoute = {
  id: 'r',
  topicId: '运力',
  label: '运力',
  subjectId: 'a',
  groupIds: ['g'],
  goal: '运力扩张',
  krIds: ['kr'],
};

it('质量门只过滤启用范围内的低信号讨论，保留关键证据且可重复运行', () => {
  const input = [
    node('doc', { signalTier: 'low' }),
    node('m', { kind: 'meeting_question', signalTier: 'low' }),
    node('group', { kind: 'discussion', signalTier: 'low' }),
    node('pin', { kind: 'discussion', signalTier: 'low', pinned: true }),
  ];
  expect(gateSignals(input, false).kept).toEqual(input);
  const gated = gateSignals(input, true);
  expect(gated.kept.map((n) => n.id)).toEqual(['doc', 'm', 'pin']);
  expect(gated.excluded).toEqual([{ kind: 'discussion', id: 'group' }]);
  expect(gateSignals(gated.kept, true).excluded).toEqual([]);
});
it('线级分使用五分制，按来源类型区分同 ID，多角色成员去重，缺分使用已知层级', () => {
  const high = node('x', { score5: 5, signalTier: 'high' }),
    low = node('x', { kind: 'discussion', score5: 1, signalTier: 'low' });
  expect(lineSignal([high, high, low])).toMatchObject({ score5: 3, tier: 'high', count: 2, high: 1 });
  expect(lineSignal([node('n', { score5: NaN }), node('m', { signalTier: 'mid' })])).toMatchObject({
    score5: 2.7,
    tier: 'mid',
  });
  expect(lineSignal([])).toMatchObject({ count: 0, score5: 0, tier: 'low' });
});
it('内容达标需同时满足主题、厚度、信号；覆盖双高、三高、十成员与边界', () => {
  const fit = (label: string, ns: RoutingCandidate[]) => contentFitness(label, lineSignal(ns)).qualified;
  expect(fit('运力', members(2, 'high'))).toBe(true);
  expect(
    fit(
      '运力',
      members(2, 'high').map((n) => ({ ...n, score5: 3.99 })),
    ),
  ).toBe(false);
  expect(
    fit(
      '运力',
      members(3, 'high').map((n) => ({ ...n, score5: 2 })),
    ),
  ).toBe(true);
  expect(
    fit(
      '运力',
      members(10).map((n) => ({ ...n, score5: 4 })),
    ),
  ).toBe(true);
  expect(fit('运力', members(10))).toBe(false);
  expect(fit('其他', members(10, 'high'))).toBe(false);
});
it('区分主状态和重叠队列，14 日边界、归档、不同维度和真正关联 KR 的候选', () => {
  const lines = [
    line('新芽', { members: members(2) }),
    line('活跃', { members: [node('r', { at: '2026-11-24' }), ...members(2)] }),
    line('稳定'),
    line('脏', { subjects: [] }),
    line('重复一', { topicId: 'dup', label: '住房' }),
    line('重复二', { topicId: 'dup', label: '住房' }),
    line('运力', { members: members(3, 'high'), groupIds: ['g'] }),
    line('归档', { archived: true, members: members(3, 'high') }),
    line('城市一', { topicId: 'f', facet: '上海' }),
    line('城市二', { topicId: 'f', facet: '北京' }),
  ];
  const report = diagnoseGrowth(lines, [route], now);
  expect(report.counts).toEqual({
    new: 1,
    active: 1,
    stable: 3,
    dirty: 1,
    split_review: 2,
    anchor_candidate: 1,
    archived: 1,
    okr_candidate: 1,
  });
  expect(report.lines.find((l) => l.key === '运力')?.okrMatches[0]).toMatchObject({ routeId: 'r', krIds: ['kr'] });
  expect(diagnoseGrowth(lines, [{ ...route, krIds: [] }], now).counts.okr_candidate).toBe(0);
  expect(diagnoseGrowth([...lines].reverse(), [route], now)).toEqual(report);
});
it('QC 可显示达标线绝对数及分母，空工作区两项无数据且不影响评分', () => {
  const metric = (key: string, num: number, den: number) =>
    evaluateDimension(QC_DIMENSIONS.find((d) => d.key === key)!, { num, den });
  expect(metric('qualified_storyline_count', 4, 10)).toMatchObject({ value: 4, status: 'ok' });
  expect(metric('qualified_storyline_count', 1, 10)).toMatchObject({ value: 1, status: 'fail' });
  expect(metric('singleton_storyline_ratio', 1, 4)).toMatchObject({ value: 0.25, status: 'warn' });
  for (const k of ['qualified_storyline_count', 'singleton_storyline_ratio'])
    expect(metric(k, 0, 0)).toMatchObject({ value: null, status: 'na' });
});
it('跨议题 ID 的数字后缀疑似分裂可见，已退出的路由进入归属复核', () => {
  const a = line('a1', { label: '住房租赁', topicId: 'old1' });
  const b = line('a2', { label: '住房租赁·2', topicId: 'old2' });
  const c = line('old', { routeId: 'retired' });
  const report = diagnoseGrowth([a, b, c], [], now);
  expect(report.counts.split_review).toBe(2);
  expect(report.lines.find((l) => l.key === 'old')?.dirtyReasons).toContain('原路由已退出');
});

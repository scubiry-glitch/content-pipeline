// 借鉴 vm46 研究漏斗的选题门控卡数值硬闸：
// 缺评分/密度直接淘汰；当期高热四维加权低于 minTopicWeight 降级；同机制 R≥2 无增量顶格避让；
// momentumByChannel 识别近三日多日命中渠道；filterTopics 输出漏斗统计。
// 全部证据为合成数据；失败即表示门控接线与设计不一致。
import { describe, expect, it } from 'vitest';
import { filterTopics, momentumByChannel } from '../../src/modules/research-products/composition.js';
import {
  gateNames,
  initialProducts,
  type Evidence,
} from '../../src/modules/research-products/contracts.js';
import type { Run } from '../../src/modules/research-products/store.js';

const gates = Object.fromEntries(
  gateNames.map((g) => [g, { status: 'pass', reason: '模拟候选生成器自评' }]),
);
const scores = { density: 2, momentum: 8, importance: 8, actionability: 7, weighted: 6.6 };
const density = { N: 1, S: 2, L: 0, R: 0 };

function iso(daysAgo: number) {
  return new Date(Date.now() - daysAgo * 86400000).toISOString();
}
function evidenceItem(id: string, channel: string, daysAgo: number, internal = false): Evidence {
  return {
    id,
    sourceId: internal ? null : id,
    title: '模拟原文',
    quote: '模拟正文 ' + id,
    locator: '模拟原文第1段',
    figure: '',
    basis: '',
    digest: id,
    verification: 'single',
    confidentiality: 'public',
    channel,
    origin: internal ? '工作区文档' : 'https://example.test/' + id,
    originalUrl: internal ? undefined : 'https://example.test/' + id,
    observedAt: iso(daysAgo),
  };
}
function makeRun(config: Record<string, unknown>, history: unknown[] = [], evidence: Evidence[] = [
  evidenceItem('b2e2ed04-3333-4000-8000-000000000001', '银行监管公告', 0),
  evidenceItem('b2e2ed04-4444-4000-8000-000000000002', '银行监管公告', 0),
]): Run {
  return {
    issue_date: '2026-12-10',
    input: {
      config: { ...initialProducts('99wiki').learning!, ...config },
      history,
      evidence,
      dismissedTopics: [],
    },
  } as unknown as Run;
}
function topic(overrides: Record<string, unknown> = {}) {
  return {
    title: '模拟选题：银行渠道动作进入兑现窗口',
    key: '渠道兑现窗口',
    tier: '加速趋势',
    mechanism: '渠道兑现窗口机制',
    action: '决定是否调整资源配置',
    responsible: '模拟业务团队',
    gates,
    incremental: '',
    evidenceIds: ['b2e2ed04-3333-4000-8000-000000000001'],
    scores,
    density,
    ...overrides,
  };
}

describe('momentumByChannel', () => {
  it('识别近三日多日命中的渠道并计算连续天数', () => {
    const evidence = [
      evidenceItem('a1', '银行监管公告', 0),
      evidenceItem('a2', '银行监管公告', 1),
      evidenceItem('a3', '银行财富管理政策', 2),
      evidenceItem('a4', '单日渠道', 0),
    ];
    const m = momentumByChannel(evidence, 'Asia/Shanghai');
    const bankReg = m.byChannel.find((c) => c.channel === '银行监管公告');
    expect(bankReg?.streak).toBe(2);
    expect(bankReg?.days.filter((d) => d.count > 0).length).toBe(2);
    expect(m.byChannel.some((c) => c.channel === '单日渠道')).toBe(false);
  });
  it('不含渠道信息的证据不参与动量统计', () => {
    const evidence = [evidenceItem('a1', '', 0), evidenceItem('a2', '', 1)];
    expect(momentumByChannel(evidence, 'Asia/Shanghai').byChannel).toHaveLength(0);
  });
});

describe('选题门控卡数值硬闸', () => {
  it('缺少 scores 或 density 的题目直接淘汰', () => {
    const run = makeRun({ minTopicWeight: 0 }, []);
    const result = filterTopics(run, { topics: [topic({ scores: undefined })], rejected: [] });
    expect(result.topics).toHaveLength(0);
    expect(result.rejected.at(-1)?.reason).toContain('四维评分');
  });
  it('当期高热加权低于 minTopicWeight 时降级观察', () => {
    const run = makeRun({ minTopicWeight: 7, minHotSources: 1, requireInternalForHot: false }, []);
    const low = topic({
      tier: '当期高热',
      scores: { ...scores, weighted: 5.5 },
      evidenceIds: ['b2e2ed04-4444-4000-8000-000000000002'],
    });
    const result = filterTopics(run, { topics: [low], rejected: [] });
    expect(result.topics).toHaveLength(0);
    expect(result.rejected.at(-1)?.reason).toContain('低于门限');
  });
  it('当期高热加权达标则入选', () => {
    const run = makeRun({ minTopicWeight: 7, minHotSources: 1, requireInternalForHot: false }, []);
    const high = topic({
      tier: '当期高热',
      scores: { ...scores, weighted: 7.8 },
      evidenceIds: ['b2e2ed04-4444-4000-8000-000000000002'],
    });
    const result = filterTopics(run, { topics: [high], rejected: [] });
    expect(result.topics).toHaveLength(1);
  });
  it('minTopicWeight 为 0 时不做加权门控（兼容旧配置）', () => {
    const run = makeRun({ requireInternalForHot: false, minHotSources: 1 }, []);
    const low = topic({
      tier: '当期高热',
      scores: { ...scores, weighted: 2 },
      evidenceIds: ['b2e2ed04-4444-4000-8000-000000000002'],
    });
    const result = filterTopics(run, { topics: [low], rejected: [] });
    expect(result.topics).toHaveLength(1);
  });
  it('同机制近 30 天两次在册且无增量时顶格避让', () => {
    const history = [
      { key: '渠道兑现窗口', title: '历史一', mechanism: '渠道兑现窗口机制', date: '2026-12-01' },
      { key: '历史二', title: '历史二', mechanism: '渠道兑现窗口机制', date: '2026-12-05' },
    ];
    const run = makeRun({}, history);
    const result = filterTopics(run, { topics: [topic()], rejected: [] });
    expect(result.topics).toHaveLength(0);
    expect(result.rejected.at(-1)?.reason).toContain('顶格避让');
  });
  it('同机制两次在册但有增量说明时放行', () => {
    const history = [
      { key: '渠道兑现窗口', title: '历史一', mechanism: '渠道兑现窗口机制', date: '2026-12-01' },
      { key: '历史二', title: '历史二', mechanism: '渠道兑现窗口机制', date: '2026-12-05' },
    ];
    const run = makeRun({}, history);
    const result = filterTopics(run, {
      topics: [topic({ incremental: '本次新增模拟兑现数据，回答此前缺口' })],
      rejected: [],
    });
    expect(result.topics).toHaveLength(1);
  });
  it('漏斗统计包含候选数、加权汇总与动量渠道', () => {
    const run = makeRun({ requireInternalForHot: false, minHotSources: 1 }, []);
    const evidence = [evidenceItem('b2e2ed04-3333-4000-8000-000000000001', '银行监管公告', 0)];
    (run.input.evidence as Evidence[]).push(evidence[0]);
    const result = filterTopics(run, {
      topics: [topic({ density: { ...density, N: 0 } })],
      rejected: [{ title: '模拟淘汰题', reason: '增量不足' }],
    });
    expect(result.funnel).toBeDefined();
    expect(result.funnel!.selected).toBe(1);
    expect(result.funnel!.candidates).toBe(2);
    expect(result.funnel!.avgWeighted).toBe(6.6);
    expect(result.funnel!.maxWeighted).toBe(6.6);
    expect(result.funnel!.zeroInternalHits).toBe(1);
  });
});

it('实际引文覆盖虚报密度，模型拒绝和规则淘汰各计一次', () => {
  const r = makeRun({});
  const out = filterTopics(r, {
    topics: [topic(), topic()],
    rejected: [{ title: '评审拒绝', reason: '无增量' }],
  });
  expect(out.topics[0].density).toMatchObject({ N: 0, S: 1 });
  expect(out.funnel).toMatchObject({ candidates: 3, selected: 1, rejectedCount: 2, zeroInternalHits: 1 });
});

it('内部引用去重，待核验外部证据不计入 S', () => {
  const id = 'b2e2ed04-3333-4000-8000-000000000001';
  const pending = 'b2e2ed04-4444-4000-8000-000000000002';
  const r = makeRun({}, [], [evidenceItem(id, '会议', 0, true),
    { ...evidenceItem(pending, '摘要', 0), verification: 'pending' }]);
  const out = filterTopics(r, { topics: [topic({ evidenceIds: [id, id, pending] })], rejected: [] });
  expect(out.topics[0].density).toMatchObject({ N: 1, S: 0 });
});

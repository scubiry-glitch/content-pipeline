import { describe, expect, it } from 'vitest';
import { buildTopicsHtml } from '../../src/modules/research-products/topicsReportHtml.js';
import { gateNames } from '../../src/modules/research-products/contracts.js';
import type { Run } from '../../src/modules/research-products/store.js';

const gates = Object.fromEntries(
  gateNames.map((k) => [k, { status: 'pass' as const, reason: '成立：' + k }]),
);

const run = {
  id: '11111111-1111-4111-8111-111111111111',
  workspace_id: '22222222-2222-4222-8222-222222222222',
  product: 'learning',
  kind: 'topics',
  step: 'topics',
  business_key: '2026-12-10',
  version: 2,
  issue_date: '2026-12-10',
  state: 'ready',
  input: {
    cutoff: '2026-12-10T23:00:00+08:00',
    config: { scope: '江苏银行零售业务、信贷、财富与渠道', minTopicWeight: 6 },
    evidence: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        title: '多家银行上调代销公募基金风险评级',
        publisher: '中国证券报',
        originalUrl: 'https://www.cs.com.cn/x/1',
        observedAt: '2026-12-08T09:00:00+08:00',
        digest: 'd1',
        snippet: '',
        content: '',
        confidentiality: 'public',
      },
    ],
  },
} as unknown as Run;

const result = {
  topics: [
    {
      key: 't1',
      title: '多家银行按孰高原则上调代销公募基金风险评级（R3→R4）',
      tier: '当期高热',
      mechanism: '债市波动下渠道端风险分层执行，代销货架适当性再定价。',
      responsible: '财富管理部 · 代销适当性',
      action: '对照同业评级调整基线，校准本行代销货架风险分层与投诉防线。',
      evidenceIds: ['33333333-3333-4333-8333-333333333333'],
      gates,
      incremental: '评级域内部零命中，外部两家权威财经媒体两日连发。',
      scores: { density: 6, momentum: 6, importance: 7, actionability: 7, weighted: 6.6 },
      density: { N: 2, S: 5, L: 0, R: 1 },
      indexHits: 0,
      counterClaim: '上调评级是市场波动下的被动合规动作，而非主动风控能力提升。',
      lossIfWrong: '若为被动合规，提前校准货架的边际收益有限，占用条线资源。',
    },
  ],
  rejected: [
    { title: '贴息政策倒计时 银行坐不住了', reason: '与 2026-12-09 已入选机制完全相同，按机制去重。' },
  ],
  funnel: {
    candidates: 3,
    selected: 1,
    rejectedCount: 7,
    maxWeighted: 6.6,
    avgWeighted: 6.6,
    zeroInternalHits: 0,
    momentumChannels: ['银行代销公募基金 风险评级', '消费金融 信用卡 动态'],
  },
};

describe('topicsReportHtml', () => {
  const html = buildTopicsHtml(run, result);

  it('标题为中文：选题单 + 日期 + 版本，不含 kind 英文与 workspace UUID', () => {
    expect(html).toContain('深度学习选题单');
    expect(html).toContain('2026-12-10');
    expect(html).toContain('v2');
    expect(html).not.toContain('topics-v');
    expect(html).not.toContain(run.workspace_id);
    expect(html).not.toContain(run.id);
  });

  it('头部呈现范围与密级', () => {
    expect(html).toContain('江苏银行零售业务、信贷、财富与渠道');
    expect(html).toContain('密级');
  });

  it('研究漏斗渲染候选/入选/淘汰与加权统计', () => {
    expect(html).toContain('候选');
    expect(html).toContain('入选');
    expect(html).toContain('淘汰');
    expect(html).toContain('6.6');
    expect(html).toContain('动量渠道');
    expect(html).toContain('银行代销公募基金 风险评级');
  });

  it('门控卡渲染四维评分、N·S·L·R、反方观点与误判损失', () => {
    expect(html).toContain('门控卡');
    expect(html).toContain('密度');
    expect(html).toContain('反方观点');
    expect(html).toContain('误判损失');
    expect(html).toContain('本地索引命中');
    expect(html).toContain('N=2');
  });

  it('淘汰记录为编号条目且含理由', () => {
    expect(html).toContain('观察及淘汰');
    expect(html).toContain('贴息政策倒计时');
    expect(html).toContain('按机制去重');
  });

  it('证据来源编号引用可回查', () => {
    expect(html).toContain('证据来源');
    expect(html).toContain('中国证券报');
    expect(html).toContain('〔1〕');
  });

  it('保留 A4 分页与溢出 QA 检查脚本及页码页脚', () => {
    expect(html).toContain('dataset.overflow');
    expect(html).toContain('dataset.pages');
    expect(html).toContain('P.');
    expect(html).toContain('@page{size:A4');
  });
});

it('显示内部来源和对标问题，转义议题文本',()=>{
  const t=result.topics[0];
  const html=buildTopicsHtml(run,{...result,topics:[{...t,concern:{key:'k',kind:'内部热点',question:'关切<script>',reference:'对标留存',resonance:true,evidenceIds:t.evidenceIds}}]});
  expect(html).toContain('内外共振');
  expect(html).toContain('关切&lt;script&gt;');
  expect(html).toContain('对标留存');
});

it('逐条分页观察记录和证据，保留长清单的最后一项',()=>{
  const rejected=Array.from({length:36},(_,i)=>({title:'合成议题'+i,reason:'保留完整理由。'.repeat(18)}));
  const html=buildTopicsHtml(run,{...result,rejected});
  expect(html.match(/<ol class="reject">/g)).toHaveLength(36);
  expect(html).toContain('合成议题35');
});
it('外部原始来源为零时明确标注待核验，不把模型自评当作核验',()=>{
  const t={...result.topics[0],tier:'加速趋势',density:{...result.topics[0].density,S:0}};
  expect(buildTopicsHtml(run,{...result,topics:[t]})).toContain('缺少已核验的外部原始来源');
});

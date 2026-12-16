import { describe, it, expect, vi } from 'vitest';
import { runTopicPipeline } from '../../src/modules/research-products/topicPipeline.js';
import { externalGap } from '../../src/modules/research-products/externalReview.js';
import { isPrimaryHost } from '../../src/modules/research-products/publicSearch.js';
import { initialProducts } from '../../src/modules/research-products/contracts.js';
import type { Run } from '../../src/modules/research-products/store.js';

const iso = (d: number) => new Date(Date.UTC(2026, 11, d, 2)).toISOString();
const U = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ev = (id: string, title: string, observedAt = iso(8)) => ({
  id,
  digest: id + '-d',
  sourceId: 'sv-' + id,
  sourceRef: 'https://example.com/' + id,
  sourceUrl: 'https://example.com/' + id,
  originalUrl: 'https://example.com/' + id,
  sourceDate: observedAt,
  title,
  quote: '正文 ' + id,
  locator: '检索摘要',
  figure: '',
  basis: '',
  verification: 'single' as const,
  confidentiality: 'public' as const,
  channel: '测试渠道',
  origin: 'https://example.com/' + id,
  observedAt,
});
const run = (over: Partial<Run['input']> = {}): Run =>
  ({
    id: 'r1',
    kind: 'topics',
    product: 'learning',
    step: 'compose',
    issue_date: '2026-12-10',
    state: 'running',
    result: {},
    input: {
      cutoff: iso(10),
      evidence: [ev(U(1), '多家银行上调代销公募风险评级'), ev(U(2), '社保基金境内投资管理办法发布')],
      localEvidenceIds: [],
      gaps: [],
      history: [],
      dismissedTopics: [],
      internalIndex: [{ keyword: '代销公募', hits: 2 }],
      config: {
        scope: '江苏银行零售',
        rules: '可执行',
        channels: ['银行代销公募基金 风险评级'],
        primaryDomains: ['cs.com.cn'],
        minHotSources: 1,
        requireInternalForHot: false,
        minTopicWeight: 6,
        timezone: 'Asia/Shanghai',
        cutoff: '06:00',
        topicCandidates: 4,
      },
      ...over,
    },
  }) as unknown as Run;

const passGates = () =>
  Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => ['T' + (i + 1), { status: 'pass', reason: '成立' }]),
  );
const topic = (key: string, title: string, evidenceIds = [U(1)]) => ({
  key,
  title,
  tier: '当期高热',
  mechanism: key,
  responsible: '零售条线',
  action: '校准货架',
  evidenceIds,
  incremental: '新增评级动作 12-10 报道',
  gates: passGates(),
  scores: { density: 7, momentum: 7, importance: 6, actionability: 6, weighted: 6.6 },
  density: { N: 1, S: 1, L: 0, R: 1 },
  counterClaim: '评级上调或为监管统一要求，无个股差异',
  lossIfWrong: '误判损失为调研工时',
});

const model = vi.fn(async (_task: string, _instr: string, _data: unknown) => {
  throw new Error('脚本未设置');
});
const tx = async (_ws: string, fn: (db: never) => Promise<unknown>) => fn({} as never);
const deps = (gatherHits: unknown[] = [], gatherErr = false) => ({
  ws: 'ws1',
  tx,
  gather: async () => {
    if (gatherErr) throw new Error('检索失败');
    return gatherHits;
  },
});

describe('选题流水线：立候选 → 逐题补搜 → 逐题评审', () => {
  it('候选不足下限时仍全部评审，并在说明中记录缺口', async () => {
    model.mockImplementationOnce(async (_t, _i, data: any) => ({
      candidates: [
        { key: '代销公募评级', title: '多家银行上调代销公募评级', tier: '当期高热', mechanism: '代销公募评级', keywords: ['代销公募 评级'], preliminaryIds: [U(1)] },
        { key: '社保投资办法', title: '社保基金投资办法扩容', tier: '前瞻', mechanism: '社保投资办法', keywords: ['社保基金 投资'], preliminaryIds: [U(2)] },
      ],
    }));
    model.mockImplementation(async (_t, _i, data: any) =>
      data.candidate?.key === '社保投资办法'
        ? { rejectedReason: '本行承担路径远，观察' }
        : { topic: topic('代销公募评级', '多家银行上调代销公募评级') },
    );
    const r = run();
    const out = await runTopicPipeline(r, { model, ...deps() });
    expect(out.topics).toHaveLength(1);
    expect(out.topics[0].key).toBe('代销公募评级');
    expect(out.rejected.some((x) => x.title.includes('社保'))).toBe(true);
    expect(out.candidateGaps.join('')).toContain('候选 2 个低于下限 4');
  });

  it('每个候选补搜一次，新证据落库、并入本期证据池并写回 run.input', async () => {
    model.mockImplementationOnce(async () => ({
      candidates: [
        { key: '代销公募评级', title: '多家银行上调代销公募评级', tier: '当期高热', mechanism: '代销公募评级', keywords: ['代销公募 评级'], preliminaryIds: [U(1)] },
        { key: '社保投资办法', title: '社保基金投资办法扩容', tier: '前瞻', mechanism: '社保投资办法', keywords: ['社保基金 投资'], preliminaryIds: [U(2)] },
      ],
    }));
    model.mockImplementation(async (_t, _i, data: any) => ({
      topic: { ...topic(data.candidate.key, data.candidate.title, data.candidate.preliminaryIds), ...(data.candidate.key === '社保投资办法' ? {tier:'前瞻',forecast} : {tier:'当期高热'}) },
    }));
    const gather = vi.fn(async (query: string) => query.includes("社保") ? [] : [
      {
        title: '中证网：风险评级调整影响保有量',
        url: 'https://www.cs.com.cn/xw/202612/t20261210.htm',
        snippet: '多家银行按孰高原则执行',
        content: '多家银行按孰高原则执行 R3 到 R4 上调，2026-12-10 发布',
        source: '中证网',
        publishedAt: iso(10),
      },
    ]);
    const inserts: string[] = [];
    const txSave = async (_ws: string, fn: (db: any) => Promise<unknown>) =>
      fn({
        query: vi.fn(async (sql: string) => {
          inserts.push(sql.slice(0, 40));
          return { rows: [{ id: 'new-ev-' + inserts.length, sourceId: 'sv-' + inserts.length, digest: 'dg' }], rowCount: 1 };
        }),
      } as never);
    const r = run();
    const out = await runTopicPipeline(r, { model, ws: 'ws1', tx: txSave, gather });
    expect(gather).toHaveBeenCalledTimes(2);
    expect(gather.mock.calls[0][0]).toContain('代销公募');
    expect(inserts.filter((s) => s.startsWith('INSERT INTO research_source_versions'))).toHaveLength(1);
    const reviews = model.mock.calls.slice(-2).map(call => call[2] as any);
    expect(reviews[0].evidence).toHaveLength(2);
    expect(reviews[1].evidence.map((e: any) => e.id)).toEqual([U(2)]);
    expect(r.input.evidence.some((e: any) => e.channel === '候选深挖 · 代销公募评级')).toBe(true);
    expect(r.input.evidence.length).toBe(3);
    expect(out.topics).toHaveLength(2);
  });

  it('补搜失败只记缺口，不阻塞该候选评审', async () => {
    model.mockImplementationOnce(async () => ({
      candidates: [
        { key: '代销公募评级', title: '多家银行上调代销公募评级', tier: '当期高热', mechanism: '代销公募评级', keywords: ['代销公募 评级'], preliminaryIds: [U(1)] },
        { key: '社保投资办法', title: '社保基金投资办法扩容', tier: '前瞻', mechanism: '社保投资办法', keywords: ['社保基金 投资'], preliminaryIds: [U(2)] },
      ],
    }));
    model.mockImplementation(async (_t, _i, data: any) => ({
      topic: { ...topic(data.candidate.key, data.candidate.title, data.candidate.preliminaryIds), ...(data.candidate.key === '社保投资办法' ? {tier:'前瞻',forecast} : {tier:'当期高热'}) },
    }));
    const r = run();
    const out = await runTopicPipeline(r, { model, ...deps([], true) });
    expect(out.candidateGaps.join('')).toContain('深挖检索未完成');
    expect(out.topics).toHaveLength(2);
  });

  it('评审上下文只带该候选相关证据，独立成题互不挤占', async () => {
    model.mockImplementationOnce(async () => ({
      candidates: [
        { key: '代销公募评级', title: '多家银行上调代销公募评级', tier: '当期高热', mechanism: '代销公募评级', keywords: ['代销公募 评级'], preliminaryIds: [U(1)] },
      ],
    }));
    const seen: any[] = [];
    model.mockImplementation(async (_t, _i, data: any) => {
      seen.push(data);
      return { topic: topic('代销公募评级', '多家银行上调代销公募评级') };
    });
    const txHit = async (_ws: string, fn: (db: any) => Promise<unknown>) =>
      fn({ query: async () => ({ rows: [{ n: 7 }] }) } as never);
    const result = await runTopicPipeline(run(), { model, ws: 'ws1', tx: txHit, gather: async () => [] });
    expect(result.topics[0]).toMatchObject({ indexHits: 7, density: { N: 0 } });
    expect(seen).toHaveLength(1);
    const ctx = seen[0];
    expect(ctx.candidate.key).toBe('代销公募评级');
    expect(ctx.localHits['代销公募评级']).toBe(7);
    expect(ctx.evidence.some((e: any) => e.id === U(1))).toBe(true);
    expect(ctx.evidence.some((e: any) => e.id === U(2))).toBe(false);
  });

  it('通过 filterTopics 硬闸：低加权分被拒并给出理由', async () => {
    model.mockImplementationOnce(async () => ({
      candidates: [
        { key: '代销公募评级', title: '多家银行上调代销公募评级', tier: '当期高热', mechanism: '代销公募评级', keywords: ['代销公募 评级'], preliminaryIds: [U(1)] },
      ],
    }));
    model.mockImplementation(async () => ({
      topic: { ...topic('代销公募评级', '多家银行上调代销公募评级'), scores: { density: 1, momentum: 1, importance: 1, actionability: 1, weighted: 2 } },
    }));
    const r = run({ config: { scope: '江苏银行零售', rules: '可执行', channels: [], primaryDomains: ['cs.com.cn'], minHotSources: 2, requireInternalForHot: false, minTopicWeight: 6, timezone: 'Asia/Shanghai', cutoff: '06:00', topicCandidates: 4 } });
    const out = await runTopicPipeline(r, { model, ...deps() });
    expect(out.topics).toHaveLength(0);
    expect(out.funnel.selected).toBe(0);
    expect(JSON.stringify(out.rejected)).toContain('双维信号不足');
  });
});

it('无匹配材料时不回填全池，拒绝引用其他题的证据', async () => {
  const c = { key: '独立候选', title: '独立候选没有材料', tier: '前瞻', mechanism: '独立候选', keywords: ['不匹配'] };
  model.mockImplementationOnce(async () => ({ candidates: [c] }));
  model.mockImplementationOnce(async () => ({ topic: topic(c.key, c.title) }));
  const out = await runTopicPipeline(run(), { model, ...deps() });
  expect(out.topics).toHaveLength(0);
  expect(out.rejected[0].reason).toContain('证据');
});

const forecast = { months: 6, signal: '试点范围扩大', disproof: '试点停止', reviewOn: '2027-01-10' };
const trend = { metric: '覆盖率', points: [
  { day:'2026-12-01', excerpt:'覆盖率为10%', evidenceId:U(1) },
  { day:'2026-12-09', excerpt:'覆盖率为20%', evidenceId:U(2) },
] };
async function assess(tier: string, extra: Record<string,unknown>, reprint=false, copy=false) {
  const r=run({ evidence: [
    {...ev(U(1),'行业资料',iso(1)), quote:'覆盖率为10%'},
    {...ev(U(2),'行业资料',iso(9)), quote:copy?'覆盖率为10%':'覆盖率为20%', originalUrl:'https://example.com/'+U(reprint?1:2)},
  ] });
  const candidate={key:'覆盖率变化',title:'市场覆盖率变化',tier,mechanism:'市场覆盖率变化',keywords:['覆盖率'],preliminaryIds:[U(1),U(2)]};
  return runTopicPipeline(r,{...deps(),model:async (_t,_i,data:any)=>data.candidate
    ? {topic:{...topic(candidate.key,candidate.title,candidate.preliminaryIds),tier,...extra}}
    : {candidates:[candidate]}});
}
it('趋势要求基线、跨周原始材料和可逐字定位的序列', async()=>{
  expect((await assess('加速趋势',{trend})).topics[0]?.trend).toEqual(trend);
  for(const invalid of [
    {},{trend:{...trend,points:trend.points.slice(1)}},
    {trend:{...trend,points:[trend.points[0],{...trend.points[1],excerpt:'覆盖率为90%'}]}},
    {trend:{...trend,points:[trend.points[0],{...trend.points[1],day:'2026-12-03'}]}},
  ]) expect((await assess('加速趋势',invalid)).topics).toHaveLength(0);
  expect((await assess('加速趋势',{trend},true)).topics).toHaveLength(0);
  const copied = { ...trend, points: [trend.points[0], {...trend.points[1], excerpt:trend.points[0].excerpt}] };
  expect((await assess('加速趋势',{trend:copied},false,true)).topics).toHaveLength(0);
});
it('前瞻需要未来 3–12 个月的信号、反证和不晚于预测期的复查日期', async()=>{
  expect((await assess('前瞻',{forecast})).topics[0]?.forecast).toEqual(forecast);
  for (const patch of [{months:2},{months:13},{disproof:''},{signal:''},{reviewOn:'2026-12-10'},{reviewOn:'2027-06-11'}])
    expect((await assess('前瞻',{forecast:{...forecast,...patch}})).topics).toHaveLength(0);
});
it('热点缺少本期增量解释时留空',async()=>{
  expect((await assess('当期高热',{incremental:' '})).topics).toHaveLength(0);
});

it('isPrimaryHost 放行权威财经域名并拒绝股吧等 UGC 子域', () => {
  const domains = initialProducts('99wiki').learning!.primaryDomains;
  expect(isPrimaryHost('financialnews.com.cn', domains)).toBe(true);
  expect(isPrimaryHost('www.cls.cn', domains)).toBe(true);
  expect(isPrimaryHost('www.cnfin.com', domains)).toBe(true);
  expect(isPrimaryHost('www.bbtnews.com.cn', domains)).toBe(true);
  expect(isPrimaryHost('finance.eastmoney.com', domains)).toBe(true);
  expect(isPrimaryHost('guba.eastmoney.com', domains)).toBe(false);
  expect(isPrimaryHost('gubatr.eastmoney.com', domains)).toBe(false);
  expect(isPrimaryHost('caifuhao.eastmoney.com', domains)).toBe(false);
  expect(isPrimaryHost('news.qq.com', domains)).toBe(false);
});

it('externalGap 识别中文日期原文，拒绝年份不符的日期', () => {
  const baseRun = {
    ...run(),
    issue_date: '2026-12-11',
    input: { ...run().input, cutoff: '2026-12-10T23:00:00.000Z' },
  } as unknown as Run;
  const e1 = { ...ev(U(1), '前期报道', '2026-12-09T16:00:00.000Z'), quote: '截至11月25日，R2理财破净率升至12%' };
  const e2 = { ...ev(U(2), '当期报道', '2026-12-09T16:00:00.000Z'), quote: '截至12月10日，R2理财破净率升至17.4%' };
  const tOk = {
    ...topic('理财破净', 'R2理财破净率走高', [U(1), U(2)]),
    tier: '加速趋势' as const,
    trend: {
      metric: '破净率',
      points: [
        { day: '2026-11-25', excerpt: '截至11月25日，R2理财破净率升至12%', evidenceId: U(1) },
        { day: '2026-12-10', excerpt: '截至12月10日，R2理财破净率升至17.4%', evidenceId: U(2) },
      ],
    },
  };
  expect(externalGap(baseRun, tOk as any, [e1, e2])).toBeUndefined();

  const eFullYear = { ...e1, quote: '截至2026年11月25日，R2理财破净率升至12%' };
  const tFullYear = {
    ...tOk,
    trend: {
      metric: '破净率',
      points: [
        { day: '2026-11-25', excerpt: '截至2026年11月25日，R2理财破净率升至12%', evidenceId: U(1) },
        { day: '2026-12-10', excerpt: '截至12月10日，R2理财破净率升至17.4%', evidenceId: U(2) },
      ],
    },
  };
  expect(externalGap(baseRun, tFullYear as any, [eFullYear, e2])).toBeUndefined();

  const eWrongYear = { ...e1, quote: '截至2025年11月25日，R2理财破净率升至12%' };
  const tWrongYear = {
    ...tOk,
    trend: {
      metric: '破净率',
      points: [
        { day: '2026-11-25', excerpt: '截至2025年11月25日，R2理财破净率升至12%', evidenceId: U(1) },
        { day: '2026-12-10', excerpt: '截至12月10日，R2理财破净率升至17.4%', evidenceId: U(2) },
      ],
    },
  };
  expect(externalGap(baseRun, tWrongYear as any, [eWrongYear, e2])).toContain('趋势观测须按时间递增');
});

it('draft 禁提内部议题且透传 publishedDay 不污染原证据，review 明确 N=0 为正常', async () => {
  const e1 = { ...ev(U(1), '多家银行上调代销公募风险评级', '2026-12-10T16:00:00.000Z'), channel: '银行代销公募基金 风险评级' };
  const e2 = { ...ev(U(2), '多家银行持续跟进上调代销评级', '2026-12-09T16:00:00.000Z'), channel: '银行代销公募基金 风险评级' };
  const r = run({
    cutoff: '2026-12-10T23:00:00.000Z',
    evidence: [e1, e2],
  });
  r.issue_date = '2026-12-11';
  const calls: { instr: string; data: any }[] = [];
  const localModel = vi.fn(async (_t: string, instr: string, data: any) => {
    calls.push({ instr, data });
    if (!data.candidate) {
      return {
        candidates: [
          { key: 'internal-1234', title: '团队分工内部议题', tier: '当期高热', mechanism: '内部分工', keywords: ['分工'], preliminaryIds: [U(1)] },
          { key: '代销公募评级', title: '多家银行上调代销公募评级', tier: '当期高热', mechanism: '代销公募评级', keywords: ['代销公募'], preliminaryIds: [U(1), U(2)] },
        ],
      };
    }
    return { topic: topic('代销公募评级', '多家银行上调代销公募评级', [U(1), U(2)]) };
  });
  const gather = vi.fn(async () => []);
  const out = await runTopicPipeline(r, { model: localModel, ws: 'ws1', tx, gather });
  expect(out.topics).toHaveLength(1);
  expect(gather).toHaveBeenCalledTimes(1);
  expect(calls).toHaveLength(2);
  expect(calls[0].instr).toContain('内部');
  expect(calls[0].data.evidence[0].publishedDay).toBe('2026-12-11');
  expect(calls[0].data.evidence[1].publishedDay).toBe('2026-12-10');
  expect((r.input.evidence![0] as any).publishedDay).toBeUndefined();
  expect(calls[1].instr).toContain('N=0');
  expect(calls[1].data.evidence[0].publishedDay).toBe('2026-12-11');
  expect(calls[1].data.momentum.byChannel.some((m: any) => m.channel === '银行代销公募基金 风险评级')).toBe(true);
});

it('deepen 趋势候选传 month，单条保存异常跳过并保留已入库证据且不报深挖未完成，409 仍上抛', async () => {
  const e1 = { ...ev(U(1), '前期基线', '2026-12-01T04:00:00.000Z'), quote: '2026-12-01 指标10%' };
  const r = run({ evidence: [e1] });
  const localModel = vi.fn(async (_t: string, _i: string, data: any) => {
    if (!data.candidate) {
      return {
        candidates: [
          { key: '指标趋势', title: '行业指标持续上升趋势', tier: '加速趋势', mechanism: '指标上升', keywords: ['指标'], preliminaryIds: [U(1)] },
        ],
      };
    }
    const freshId = U(9);
    const freshHit = data.evidence.find((e: any) => e.id === freshId);
    return {
      topic: {
        ...topic('指标趋势', '行业指标持续上升趋势', freshHit ? [U(1), freshId] : [U(1)]),
        tier: '加速趋势',
        trend: {
          metric: '指标',
          points: [
            { day: '2026-12-01', excerpt: '2026-12-01 指标10%', evidenceId: U(1) },
            { day: '2026-12-09', excerpt: '2026-12-09 指标20%', evidenceId: freshHit ? freshId : U(1) },
          ],
        },
      },
    };
  });
  const gather = vi.fn(async () => [
    { title: '合规命中', url: 'https://www.cs.com.cn/good.html', snippet: 's', content: '2026-12-09 指标20%', source: '中证网', publishedAt: iso(9) },
    { title: '坏条目', url: 'https://bad.example/fail', snippet: 's', content: 'bad', source: 'bad', publishedAt: iso(9) },
  ]);
  const txPartialFail = async (_ws: string, fn: (db: any) => Promise<unknown>) =>
    fn({
      query: vi.fn(async (_sql: string, params: unknown[]) => {
        if (JSON.stringify(params).includes('bad.example')) throw new Error('单条入库失败');
        return { rows: [{ id: U(9), sourceId: 'sv-saved-1', digest: 'dg-1' }], rowCount: 1 };
      }),
    } as never);
  const out = await runTopicPipeline(r, { model: localModel, ws: 'ws1', tx: txPartialFail, gather });
  expect(gather).toHaveBeenCalledWith(expect.any(String), { dateRange: 'month' });
  expect(out.candidateGaps.join('')).not.toContain('深挖检索未完成');
  expect(out.topics).toHaveLength(1);

  const tx409 = async (_ws: string, fn: (db: any) => Promise<unknown>) =>
    fn({
      query: vi.fn(async () => {
        throw Object.assign(new Error('租约已失效'), { statusCode: 409 });
      }),
    } as never);
  await expect(runTopicPipeline(run({ evidence: [e1] }), { model: localModel, ws: 'ws1', tx: tx409, gather })).rejects.toThrow('租约已失效');
});

it('externalGap 初审不合规则触发一次修复，修复合规后入选', async () => {
  const e2 = ev(U(2), '社保基金养老金融新政', '2026-12-09T16:00:00.000Z');
  const r = run({ evidence: [e2] });
  const localModel = vi.fn(async (_t: string, _i: string, data: any) => {
    if (!data.candidate) {
      return {
        candidates: [
          { key: '养老金融前瞻', title: '个人养老金长期配置转型', tier: '前瞻', mechanism: '养老配置', keywords: ['养老金'], preliminaryIds: [U(2)] },
        ],
      };
    }
    if (data.validationGap) {
      return {
        topic: {
          ...topic('养老金融前瞻', '个人养老金长期配置转型', [U(2)]),
          tier: '前瞻',
          forecast: { months: 3, signal: '试点扩大', disproof: '试点停止', reviewOn: '2027-03-10' },
        },
      };
    }
    return {
      topic: {
        ...topic('养老金融前瞻', '个人养老金长期配置转型', [U(2)]),
        tier: '前瞻',
        forecast: { months: 3, signal: '试点扩大', disproof: '试点停止', reviewOn: '2027-03-31' },
      },
    };
  });
  const out = await runTopicPipeline(r, { model: localModel, ws: 'ws1', tx, gather: async () => [] });
  expect(localModel).toHaveBeenCalledTimes(3);
  expect(out.topics).toHaveLength(1);
  expect(out.topics[0].forecast.reviewOn).toBe('2027-03-10');
});

it('待核验材料只能作线索，不能支撑任一趋势点或单独支撑前瞻',()=>{
  const first={...ev(U(1),'基线',iso(1)),quote:'覆盖率为10%'};
  const latest={...ev(U(2),'观测',iso(9)),quote:'覆盖率为20%'};
  const draft=topic('变化','覆盖率变化',[U(1),U(2)]);
  for (const index of [0,1]) {
    const sources=[first,latest].map((e,i)=>i===index?{...e,verification:'pending' as const}:e);
    expect(externalGap(run(),{...draft,tier:'加速趋势',trend} as any,sources)).toContain('待核验');
    expect(externalGap(run(),{...draft,tier:'前瞻',forecast} as any,sources)).toBeUndefined();
    expect(externalGap(run(),{...draft,tier:'前瞻',forecast} as any,[sources[index]])).toContain('前瞻');
  }
});
it('同址补搜拿到原文时使用新证据，不复用内部同址材料或待核验摘要',async()=>{
  const url='https://www.cs.com.cn/new.html';
  const r=run({evidence:[
    {...ev(U(3),'私有记录'),origin:url,sourceId:null,confidentiality:'internal'},
    {...ev(U(4),'旧摘要'),origin:url,sourceUrl:url,verification:'pending'},
  ]});
  const candidate={key:'覆盖率提高',title:'市场覆盖率提高',tier:'当期高热',mechanism:'覆盖率提高',keywords:['覆盖率'],preliminaryIds:[U(4)]};
  let received:string[]=[];
  const out=await runTopicPipeline(r,{
    ws:'ws1',tx:async (_ws,fn)=>fn({query:async()=>({rows:[{id:U(9),sourceId:'new',digest:'digest'}]})} as never),
    gather:async()=>[{title:'覆盖率提高',url,snippet:'摘要',content:'覆盖率正文',publishedAt:iso(9),source:'中证网'}],
    model:async(_t,_i,data:any)=>{
      if (!data.candidate) return {candidates:[candidate]};
      received=data.evidence.map((e:any)=>e.id);
      return {topic:topic(candidate.key,candidate.title,[U(9)])};
    },
  });
  expect(received).toEqual([U(9)]);
  expect(out.topics).toHaveLength(1);
  expect(r.input.evidence?.find(e=>e.id===U(4))?.verification).toBe('pending');
});

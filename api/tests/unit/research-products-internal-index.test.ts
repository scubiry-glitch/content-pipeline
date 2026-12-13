// 本地组织记忆索引（借鉴 vm46 INDEX）：候选词提取、命中计数、T8 虚报拦截。
// 全部数据为合成/内存实现；失败即表示索引接线与设计不一致。
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import {
  indexTerms,
  buildInternalIndex,
  countTerm,
  countLocalFiles,
  resetIndexCache,
  auditTopics,
} from '../../src/modules/research-products/internalIndex.js';
import { cutoffInstant } from '../../src/modules/research-products/contracts.js';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  gateNames,
  initialProducts,
} from '../../src/modules/research-products/contracts.js';
import type { Run } from '../../src/modules/research-products/store.js';

// 默认关闭本地语料，避免测试读到真实 ~/feishu-workspace；文档语料用例自行打开。
let savedRoots: string | undefined;
beforeAll(() => {
  savedRoots = process.env.RESEARCH_INDEX_ROOTS;
  process.env.RESEARCH_INDEX_ROOTS = '';
  resetIndexCache();
});
afterAll(() => {
  if (savedRoots === undefined) delete process.env.RESEARCH_INDEX_ROOTS;
  else process.env.RESEARCH_INDEX_ROOTS = savedRoots;
  resetIndexCache();
});

describe('indexTerms', () => {
  it('按非文字符切段、过滤单字、去重、限量', () => {
    const terms = indexTerms(['银行监管公告', '银行·代销公募，适当性管理！a', '银行'], 12);
    expect(terms.filter((t) => t.length >= 2)).toEqual(expect.arrayContaining(['银行监管公告', '银行', '代销公募', '适当性管理']));
  });
  it('长 CJK 串切块到词粒度（vm46 INDEX 粒度）', () => {
    const terms = indexTerms(['银行代销公募风险评级上调'], 12);
    expect(terms).toContain('代销公募');
    expect(terms).toContain('风险评级');
  });
  it('达到上限即停止', () => {
    const terms = indexTerms(['甲乙 丙丁 戊己 庚辛 壬癸'], 3);
    expect(terms).toHaveLength(3);
  });
});

describe('cutoffInstant', () => {
  it('issue_date + cutoff + 时区换算为绝对时刻', () => {
    expect(cutoffInstant('2026-12-10', '07:45', 'Asia/Shanghai')).toBe('2026-12-09T23:45:00.000Z');
    expect(cutoffInstant('2026-12-10', '00:00', 'UTC')).toBe('2026-12-10T00:00:00.000Z');
  });
});

describe('buildInternalIndex', () => {
  it('逐词计数', async () => {
    const fakeDb = {
      query: async (_sql: string, params: unknown[]) => ({
        rows: [{ n: String(params[2]).includes('1000') ? 7 : 2 }],
      }),
    };
    const index = await buildInternalIndex(fakeDb as any, 'ws1', ['银行 1000亿 代销'], '2026-12-09T23:45:00.000Z');
    expect(index.map((t) => t.term)).toEqual(['银行', '1000亿', '代销']);
    expect(index[1].count).toBe(7);
  });
  it('countTerm 转义 ILIKE 通配符', async () => {
    const queries: unknown[][] = [];
    const fakeDb = { query: async (_sql: string, params: unknown[]) => (queries.push(params), { rows: [{ n: 0 }] }) };
    await countTerm(fakeDb as any, 'ws1', '100%折扣_表', '2026-12-09T23:45:00.000Z');
    expect(queries[0][2]).toBe('%100\\%折扣\\_表%');
  });
});

describe('countLocalFiles（本地文档语料）', () => {
  let dir: string;
  let prevEnv: string | undefined;
  beforeAll(() => {
    prevEnv = process.env.RESEARCH_INDEX_ROOTS;
    dir = mkdtempSync(path.join(tmpdir(), 'idx-'));
    mkdirSync(path.join(dir, '会议档案'));
    writeFileSync(path.join(dir, '会议档案', 'a.md'), '民生银行代销公募风险评级上调，涉及适当性管理。\n');
    writeFileSync(path.join(dir, 'b.txt'), '社保基金境内投资管理办法征求意见。\n');
    writeFileSync(path.join(dir, 'c.md'), '无关内容。\n');
    process.env.RESEARCH_INDEX_ROOTS = dir;
    resetIndexCache();
  });
  afterAll(() => {
    if (prevEnv === undefined) delete process.env.RESEARCH_INDEX_ROOTS;
    else process.env.RESEARCH_INDEX_ROOTS = prevEnv;
    resetIndexCache();
    rmSync(dir, { recursive: true, force: true });
  });
  it('递归统计含词文件数', () => {
    expect(countLocalFiles('代销公募')).toBe(1);
    expect(countLocalFiles('社保基金')).toBe(1);
    expect(countLocalFiles('不存在的词')).toBe(0);
  });
  it('环境变量置空即显式关闭本地语料', () => {
    process.env.RESEARCH_INDEX_ROOTS = '';
    resetIndexCache();
    expect(countLocalFiles('代销公募')).toBe(0);
  });
});

describe('auditTopics', () => {
  const gates = Object.fromEntries(gateNames.map((g) => [g, { status: 'pass', reason: '模拟' }]));
  function makeRun(): Run {
    return {
      issue_date: '2026-12-10',
      input: {
        config: { ...initialProducts('99wiki').learning!, cutoff: '07:45' },
        history: [],
        evidence: [],
        dismissedTopics: [],
      },
    } as unknown as Run;
  }
  const fakeDb = (hitsByKey: Record<string, number>) => ({
    query: async (_sql: string, params: unknown[]) => {
      const term = String(params[2]).slice(1, -1);
      return { rows: [{ n: hitsByKey[term] ?? 0 }] };
    },
  });
  it('已核算内部引用后保留逐词快照，长词零命中不推翻真实引文', async () => {
    const result = await auditTopics(fakeDb({}) as any, 'ws1', makeRun(), {
      topics: [{ key: '完整长词', mechanism: '完整机制', indexHits: 7, density: { N: 3 } }],
      byTopic: { 完整长词: { internalIds: ['a', 'b', 'c'] } },
    });
    expect(result.topics).toMatchObject([{ indexHits: 7, density: { N: 3 } }]);
  });
  it('虚报内部密度 N>=3 且索引零命中 → 降级观察并修正漏斗', async () => {
    const r = makeRun();
    const result = await auditTopics(fakeDb({}) as any, 'ws1', r, {
      topics: [
        { title: '虚报题', key: '渠道兑现窗口', mechanism: '渠道兑现窗口机制', tier: '加速趋势', gates, density: { N: 4, S: 1, L: 0, R: 0 } },
      ],
      rejected: [],
      funnel: { candidates: 1, selected: 1, rejectedCount: 0, maxWeighted: 6, avgWeighted: 6, zeroInternalHits: 0, momentumChannels: [] },
    });
    expect(result.topics).toHaveLength(0);
    expect(result.rejected[0].reason).toContain('本地索引零命中');
    expect(result.funnel.selected).toBe(0);
    expect(result.funnel.rejectedCount).toBe(1);
  });
  it('索引有命中的题目保留并挂载 indexHits', async () => {
    const r = makeRun();
    const result = await auditTopics(fakeDb({ 渠道兑现窗口: 12 }) as any, 'ws1', r, {
      topics: [
        { title: '正常题', key: '渠道兑现窗口', mechanism: '其他机制', tier: '加速趋势', gates, density: { N: 2, S: 1, L: 0, R: 0 } },
      ],
      rejected: [],
    });
    expect(result.topics).toHaveLength(1);
    expect(result.topics[0].indexHits).toBe(12);
  });
  it('小样本内部声明（N<3）索引零命中时不降级，仅挂载零命中', async () => {
    const r = makeRun();
    const result = await auditTopics(fakeDb({}) as any, 'ws1', r, {
      topics: [
        { title: '新机制题', key: '全新机制', mechanism: '全新机制二', tier: '前瞻', gates, density: { N: 1, S: 2, L: 0, R: 0 } },
      ],
      rejected: [],
    });
    expect(result.topics).toHaveLength(1);
    expect(result.topics[0].indexHits).toBe(0);
  });
});

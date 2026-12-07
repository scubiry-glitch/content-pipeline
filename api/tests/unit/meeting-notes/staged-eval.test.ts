/**
 * ADR-005 G1.6 · staged vs oneshot A/B 评估：纯函数部分（脚本本身的 IO / 真实 LLM 调用不在单测里）
 */
import { describe, it, expect } from 'vitest';
import {
  extractRawQuotes,
  transcriptQuoteHitRate,
  oneshotLoss,
  stagedCoverage,
  renderEvalReport,
  fillRate,
  stagedCallBreakdown,
  type EvalRow,
} from '../../../src/modules/meeting-notes/runs/staged/evalReport.js';

describe('extractRawQuotes', () => {
  it('从 oneshot 原始输出（可能被截断）里取出所有 quote 字符串，处理转义', () => {
    const raw = '{"axes":{"people":[{"quote":"我们先做华东"},{"quote":"他说\\"不行\\""}],"x":{"quote": "最后一条被截';
    expect(extractRawQuotes(raw)).toEqual(['我们先做华东', '他说"不行"']);
  });
  it('空 / 非字符串输入返回空数组', () => {
    expect(extractRawQuotes(null)).toEqual([]);
    expect(extractRawQuotes('')).toEqual([]);
  });
});

describe('transcriptQuoteHitRate', () => {
  it('按全文逐字（忽略空白标点）计算命中率；无引文时为 null', () => {
    const content = '张三：我们先做华东，再看华南。\n李四：好的。';
    expect(transcriptQuoteHitRate(['先做华东再看华南', '先做西北'], content)).toEqual({ checked: 2, matched: 1, rate: 0.5 });
    expect(transcriptQuoteHitRate([], content)).toEqual({ checked: 0, matched: 0, rate: null });
  });
});

describe('oneshotLoss', () => {
  it('输出 token 触顶视为截断；超过转写上限视为压缩，并估算丢弃比例', () => {
    expect(oneshotLoss({ contentChars: 30000, outputTokens: 16384, rawTruncated: false, maxTokens: 16384 }))
      .toMatchObject({ outputTruncated: true, condensed: false, droppedPct: 0 });
    const long = 'x'.repeat(240000);
    const r = oneshotLoss({ contentChars: long.length, outputTokens: 9000, rawTruncated: null, maxTokens: 16384, content: long });
    expect(r.outputTruncated).toBe(false);
    expect(r.condensed).toBe(true);
    expect(r.droppedPct).toBeGreaterThan(50);
  });
  it('rawTruncated=true 也算截断', () => {
    expect(oneshotLoss({ contentChars: 100, outputTokens: 100, rawTruncated: true, maxTokens: 16384 }).outputTruncated).toBe(true);
  });
});

describe('stagedCoverage', () => {
  it('所有 turn 都被某个分段覆盖时为 100%', () => {
    expect(stagedCoverage(10, [{ fromTurn: 1, toTurn: 6 }, { fromTurn: 5, toTurn: 10 }])).toBe(100);
    expect(stagedCoverage(10, [{ fromTurn: 1, toTurn: 5 }])).toBe(50);
    expect(stagedCoverage(0, [])).toBe(100);
  });
});

describe('renderEvalReport', () => {
  const row: EvalRow = {
    meetingId: 'm-1', title: '周会', chars: 33684,
    staged: {
      ok: true, error: null, segments: 2, coveragePct: 100, failedSegments: 0, calls: 3, inputTokens: 30000, outputTokens: 5000, ms: 60000,
      nodes: 20, relations: 8, quoteHitRateAnchored: 0.9, quoteHitRateTranscript: { checked: 18, matched: 17, rate: 0.944 },
      relationFillRate: 0.6, dropped: { nodes: 1, fields: 2, relations: 0 }, retryCalls: 1,
    },
    oneshot: {
      runId: 'r-1', calls: 1, inputTokens: 29000, outputTokens: 16384, ms: 1600000, nodes: 30, relations: 0,
      quoteHitRateTranscript: { checked: 12, matched: 7, rate: 0.583 }, loss: { outputTruncated: true, condensed: false, droppedPct: 0 },
    },
  };
  it('包含每场明细、汇总表、方法说明；数字格式化', () => {
    const md = renderEvalReport([row], { date: '2026-12-07', model: 'test-model' });
    expect(md).toContain('# staged vs oneshot A/B 评估（2026-12-07）');
    expect(md).toContain('周会');
    expect(md).toContain('94.4%');
    expect(md).toContain('58.3%');
    expect(md).toMatch(/截断/);
    expect(md).toContain('test-model');
    expect(md).toMatch(/## 汇总/);
    expect(md).toMatch(/## 方法/);
  });
  it('staged 失败的会议在表格里标出错误', () => {
    const bad = { ...row, staged: { ...row.staged, ok: false, error: 'LLM 401' } };
    expect(renderEvalReport([bad], { date: 'd', model: 'm' })).toContain('LLM 401');
  });
});

describe('G4.5 · 全流程（Stage 0–5）评估', () => {
  it('fillRate：节点中至少有一条边的占比；没有节点为 null', () => {
    expect(fillRate(['a', 'b', 'c', 'd'], new Set(['a', 'c', 'x']))).toBe(0.5);
    expect(fillRate([], new Set(['a']))).toBeNull();
  });

  it('stagedCallBreakdown：按 stage 统计调用次数', () => {
    const b = stagedCallBreakdown({
      stage1: { calls: 4 },
      stage4: { retryCalls: 2 },
      stage2: { calls: 1 },
      stage3: { calls: 5 },
      stage5: { llmCalls: 1 },
    });
    expect(b).toEqual({ stage1: 4, stage4: 2, stage2: 1, stage3: 5, stage5: 1, total: 13 });
    const none = stagedCallBreakdown({ stage1: { calls: 1 }, stage4: { retryCalls: 0 }, stage2: null, stage3: null, stage5: null });
    expect(none).toEqual({ stage1: 1, stage4: 0, stage2: 0, stage3: 0, stage5: 0, total: 1 });
  });

  it('full 模式：标题、全流程表（L2 / Stage 3 / Stage 5）与汇总行', () => {
    const base = {
      meetingId: 'm-1', title: '周会', chars: 33684,
      staged: {
        ok: true, error: null, segments: 2, coveragePct: 100, failedSegments: 0, calls: 9, inputTokens: 90000, outputTokens: 15000, ms: 120000,
        nodes: 20, relations: 8, quoteHitRateAnchored: 0.9, quoteHitRateTranscript: { checked: 18, matched: 17, rate: 0.944 },
        relationFillRate: 0.6, dropped: { nodes: 1, fields: 2, relations: 0 }, retryCalls: 1,
        full: {
          callsByStage: { stage1: 2, stage4: 1, stage2: 1, stage3: 4, stage5: 1, total: 9 },
          l2: { candidates: 22, edges: 5, proposed: 2, fillRate: 0.25, skipped: null, error: null },
          stage3: { groups: 4, failedGroups: 0, relations: 7, fillRate: 0.4, error: null },
          stage5: { analysis: 'written', narrative: true, error: null },
        },
      },
      oneshot: null,
    } as EvalRow;
    const md = renderEvalReport([base], { date: '2026-12-07', model: 'm', full: true });
    expect(md).toContain('最终评估');
    expect(md).toMatch(/## 全流程/);
    expect(md).toContain('25.0%');
    expect(md).toContain('40.0%');
    expect(md).toMatch(/L2 关系/);
    expect(md).toMatch(/Stage 3 关系/);
  });
});

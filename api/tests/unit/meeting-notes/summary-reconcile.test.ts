// ADR-007 G6.2 · 逐字稿 + 纪要互补：找纪要、对账解析（原文校验）、并入骨架、落库证据、议题卡标记
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applySummaryReconcile,
  parseSummaryReconcile,
  pickSummarySibling,
  quoteInSummary,
  reconcileDigest,
  reconcileSummary,
} from '../../../src/modules/meeting-notes/runs/staged/summaryReconcile.js';
import { emptySkeleton, type Skeleton } from '../../../src/modules/meeting-notes/runs/staged/stage1.js';
import { commitmentEvidence } from '../../../src/modules/meeting-notes/runs/staged/stage15.js';
import { assembleTopicBriefs } from '../../../src/modules/meeting-notes/l3/topicCluster.js';

const SUMMARY = `# 居住服务规划（纪要）
一、人员安排
后续计划从云南调两三人，Damon 与云端沟通人员安置。
二、认证体系
预计平台有 200 万服务者，年收入可达 2 亿且毛利 80%。
三、待办
千丈松本周转发银证通挂牌材料。`;

function skeleton(): Skeleton {
  const sk = emptySkeleton();
  sk.agendaItems = [{ localId: 'T01', title: '人员安排', anchorTurns: [3], quote: null }];
  sk.decisions = [{ localId: 'D01', anchorTurns: [3], quote: null, topics: ['T01'], title: 'Damon 从原团队带两三人', proposer: { name: 'Damon', refId: null } }];
  sk.commitments = [{ localId: 'C01', anchorTurns: [4], quote: null, topics: ['T01'], text: '大强对接 Damon', owner: { name: '大强', refId: null }, due: null }];
  return sk;
}

describe('找纪要', () => {
  const rows = [
    { id: 'half', title: '居住服务讨论_下', content: 'x'.repeat(9000) },
    { id: 'tiny', title: '居住服务纪要', content: '太短' },
    { id: 'sum', title: '智能纪要：居住服务讨论', content: 'y'.repeat(3000) },
    { id: 'long', title: '居住服务会议纪要', content: 'z'.repeat(9000) },
  ];
  it('只挑标题像纪要、明显短于逐字稿的那份；上 / 下分段与同长度转写不算', () => {
    expect(pickSummarySibling(10000, rows)?.id).toBe('sum');
    expect(pickSummarySibling(10000, rows.filter((r) => r.id !== 'sum'))).toBeNull();
  });
});

describe('对账解析', () => {
  const ctx = { summary: SUMMARY, nodeIds: new Set(['D01', 'C01']), topicIds: new Set(['T01']) };
  it('原文按去空白 / 标点比较；找不到原文的补充与矛盾丢弃；未知议程项转为新议程项', () => {
    expect(quoteInSummary('预计平台有200万服务者，年收入可达2亿', SUMMARY.replace(/[\s，。]/g, ''))).toBe(true);
    const raw = JSON.stringify({
      covered: [{ quote: 'Damon 与云端沟通人员安置', nodeIds: ['c01'] }, { quote: '无', nodeIds: ['X9'] }],
      additions: [
        { kind: 'claim', text: '认证平台 200 万服务者', topic: 'T07', newTopic: '认证体系', quote: '预计平台有 200 万服务者，年收入可达 2 亿且毛利 80%' },
        { kind: 'decision', text: '编造的结论', topic: 'T01', quote: '纪要里没有这句话' },
        { kind: 'unknown', text: '坏类型', quote: '后续计划' },
      ],
      conflicts: [
        { nodeId: 'D01', quote: '后续计划从云南调两三人', note: '纪要写从云南调人' },
        { nodeId: 'D99', quote: '后续计划从云南调两三人', note: '指向不存在的节点' },
      ],
    });
    const r = parseSummaryReconcile(raw, ctx);
    expect(r.covered).toEqual([{ quote: 'Damon 与云端沟通人员安置', nodeIds: ['C01'] }]);
    expect(r.additions).toHaveLength(1);
    expect(r.additions[0]).toMatchObject({ kind: 'claim', topic: null, newTopic: '认证体系' });
    expect(r.conflicts).toEqual([{ nodeId: 'D01', quote: '后续计划从云南调两三人', note: '纪要写从云南调人' }]);
    expect(r.issues.length).toBe(4);
  });

  it('摘要列出节点类型、议程项、负责人；LLM 报错时返回 error、不抛', async () => {
    expect(reconcileDigest(skeleton())).toEqual([
      { id: 'D01', kind: 'decision', text: 'Damon 从原团队带两三人', topic: 'T01', person: 'Damon', due: null },
      { id: 'C01', kind: 'commitment', text: '大强对接 Damon', topic: 'T01', person: '大强', due: null },
    ]);
    const llm = { completeWithSystem: vi.fn().mockRejectedValue(new Error('超时')) };
    const r = await reconcileSummary({ llm } as any, { title: '会', skeleton: skeleton(), summary: SUMMARY, retryDelayMs: 0 });
    expect(r.error).toContain('超时');
    expect(r.additions).toEqual([]);
    expect(llm.completeWithSystem).toHaveBeenCalledTimes(2);
    // 第一次限流、第二次成功：照常解析
    const flaky = { completeWithSystem: vi.fn().mockRejectedValueOnce(new Error('429')).mockResolvedValueOnce('{"covered":[],"additions":[],"conflicts":[]}') };
    const ok = await reconcileSummary({ llm: flaky } as any, { title: '会', skeleton: skeleton(), summary: SUMMARY, retryDelayMs: 0 });
    expect(ok.error).toBeNull();
  });
});

describe('并入骨架', () => {
  it('补充成为 origin=summary 节点（无轮次、原文放 summaryQuote），同名新议程项只建一次；矛盾记在节点上', () => {
    const sk = skeleton();
    const stats = applySummaryReconcile(sk, {
      additions: [
        { kind: 'claim', text: '200 万服务者', topic: null, newTopic: '认证体系', quote: '预计平台有 200 万服务者' },
        { kind: 'commitment', text: '千丈松转发挂牌材料', owner: '千丈松', due: '本周', topic: null, newTopic: '认证 体系', quote: '千丈松本周转发银证通挂牌材料' },
        { kind: 'decision', text: '人员从外部调', topic: 'T01', quote: '后续计划从云南调两三人' },
      ],
      conflicts: [{ nodeId: 'D01', quote: '后续计划从云南调两三人', note: '纪要写从云南调人' }],
    });
    expect(stats).toEqual({ added: { decision: 1, commitment: 1, question: 0, risk: 0, claim: 1 }, newAgendaItems: 1, conflicts: 1 });
    expect(sk.agendaItems?.map((t) => t.localId)).toEqual(['T01', 'T02']);
    expect(sk.claims[0]).toMatchObject({ localId: 'K01', anchorTurns: [], quote: null, topics: ['T02'], origin: 'summary', summaryQuote: '预计平台有 200 万服务者' });
    expect(sk.commitments[1]).toMatchObject({ localId: 'C02', owner: { name: '千丈松', refId: null }, due: '本周', topics: ['T02'], origin: 'summary' });
    expect(sk.decisions[1]).toMatchObject({ localId: 'D02', topics: ['T01'], origin: 'summary', proposer: null });
    expect(sk.decisions[0].summaryConflict).toEqual({ quote: '后续计划从云南调两三人', note: '纪要写从云南调人' });
  });

  it('承诺证据：逐字稿原话、纪要原文、纪要矛盾分条记录', () => {
    expect(commitmentEvidence({ anchorTurns: [4], quote: '我来对接' })).toEqual([{ turn: 4, quote: '我来对接' }]);
    expect(commitmentEvidence({ anchorTurns: [], quote: null, origin: 'summary', summaryQuote: '本周转发', summaryConflict: { quote: '下周', note: '时间不同' } })).toEqual([
      { source: 'summary', quote: '本周转发' },
      { source: 'summary_conflict', quote: '下周', note: '时间不同' },
    ]);
  });

  it('migration 054 给事实加来源列且已登记；落库写 origin', () => {
    const root = join(__dirname, '../../../src');
    expect(readFileSync(join(root, 'modules/meeting-notes/migrations/054-claims-origin.sql'), 'utf8')).toMatch(/ADD COLUMN IF NOT EXISTS origin/);
    expect(readFileSync(join(root, 'db/ensureMeetingNotesSchema.ts'), 'utf8')).toContain("'054-claims-origin.sql'");
    expect(readFileSync(join(root, 'modules/meeting-notes/migrations/055-claims-summary-conflict.sql'), 'utf8')).toMatch(/ADD COLUMN IF NOT EXISTS summary_conflict jsonb/);
    expect(readFileSync(join(root, 'db/ensureMeetingNotesSchema.ts'), 'utf8')).toContain("'055-claims-summary-conflict.sql'");
    expect(readFileSync(join(root, 'modules/meeting-notes/runs/staged/stage15.ts'), 'utf8')).toMatch(/prompt_version, origin, summary_conflict\)/);
  });
});

describe('议题卡 · 纪要标记', () => {
  const M = '11111111-1111-4111-8111-111111111111';
  const res = assembleTopicBriefs({
    targetKind: 'meeting', targetId: M, title: '会',
    decisions: [
      { id: 'd1', title: '从原团队带人', proposer_name: 'Damon', anchor_turns: [3], summary_conflict: { quote: '从云南调人', note: '纪要写从云南调人' } } as any,
      { id: 'd2', title: '先做规模', proposer_name: '整理者', anchor_turns: [], origin: 'summary' } as any,
    ],
    commitments: [{ id: 'c1', text: '转发材料', state: 'on_track', raw_name: '千丈松', anchor_turns: [], origin: 'summary' } as any],
    assumptions: [], questions: [], risks: [], judgments: [], tensions: [], counterfactuals: [], relations: [],
    claims: [{ id: 'k1', text: '200 万服务者', anchor_turns: [], origin: 'summary' }, { id: 'k2', text: '团队五六人', anchor_turns: [5], summary_conflict: { quote: '团队七八人', note: '人数不同' } }],
    agenda: {
      items: [{ id: 'a1', ord: 1, title: '人员安排', anchor_turns: [3] }, { id: 'a2', ord: 2, title: '认证体系', anchor_turns: [] }],
      members: [
        { agenda_item_id: 'a1', node_type: 'decision', node_id: 'd1' },
        { agenda_item_id: 'a1', node_type: 'decision', node_id: 'd2' },
        { agenda_item_id: 'a1', node_type: 'claim', node_id: 'k2' },
        { agenda_item_id: 'a2', node_type: 'claim', node_id: 'k1' },
        { agenda_item_id: 'a2', node_type: 'commitment', node_id: 'c1' },
      ],
    },
  });
  const [staff, cert] = res.topics;

  it('纪要补充标 fromSummary，矛盾带 summaryConflict；没有标记的条目不多出字段', () => {
    expect(staff.decisions.find((d) => d.id === 'd1')?.summaryConflict).toEqual({ quote: '从云南调人', note: '纪要写从云南调人' });
    expect(staff.decisions.find((d) => d.id === 'd2')?.fromSummary).toBe(true);
    expect(staff.backgroundFacts.find((f) => f.id === 'k2')).not.toHaveProperty('fromSummary');
    expect(staff.backgroundFacts.find((f) => f.id === 'k2')?.summaryConflict).toEqual({ quote: '团队七八人', note: '人数不同' });
    expect(cert.backgroundFacts[0]).toMatchObject({ id: 'k1', fromSummary: true });
  });

  it('纪要补充的决议不算提出人的立场；纪要补充的承诺仍挂负责人名下（带标记），不丢', () => {
    expect(staff.stances.map((s) => s.name)).toEqual(['Damon']);
    const owner = cert.stances.find((s) => s.name === '千丈松');
    expect(owner?.progress).toEqual([expect.objectContaining({ id: 'c1', fromSummary: true })]);
  });
});

describe('Stage 1 · 限流退避', () => {
  it('识别 429 / 速率限制；分段第一次被限流时等待后重试，第二次成功就用', async () => {
    const { isRateLimitError, runStage1 } = await import('../../../src/modules/meeting-notes/runs/staged/stage1.js');
    const { buildStage0 } = await import('../../../src/modules/meeting-notes/runs/staged/stage0.js');
    expect(isRateLimitError(new Error('Claude API error: 429 {"type":"rate_limit_error"}'))).toBe(true);
    expect(isRateLimitError(new Error('[1302][您的账户已达到速率限制]'))).toBe(true);
    expect(isRateLimitError(new Error('JSON 解析失败'))).toBe(false);
    const stage0 = buildStage0({ content: '张三：我们决定下月上线。' });
    const ok = JSON.stringify({ agendaItems: [{ localId: 'T1', title: '上线时间', anchorTurns: [1] }],
      decisions: [{ localId: 'D1', title: '下月上线', anchorTurns: [1], topics: ['T1'] }], relations: [] });
    const llm = { completeWithSystem: vi.fn().mockRejectedValueOnce(new Error('429 rate_limit_error')).mockResolvedValueOnce(ok) };
    const r = await runStage1({ llm } as any, { title: '会', stage0, rateLimitDelayMs: 0, thinRetry: false, consolidateAgenda: false });
    expect(r.errors).toEqual([]);
    expect(r.skeleton.decisions).toHaveLength(1);
    expect(llm.completeWithSystem).toHaveBeenCalledTimes(2);
  });
});

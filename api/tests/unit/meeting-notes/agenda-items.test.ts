/**
 * ADR-007 G6.1 · 会议议程项（LLM 一律 mock）
 *
 * - Stage 1：解析 agendaItems / topics / stances；跨段合并重映射 topics；空议程项丢弃；议程项整理；偷懒输出重试
 * - Stage 4：pruneAgenda 去掉悬空挂靠、补 anchor、丢空议程项
 * - Stage 1.5：事实 / 立场 / 议程项 / 成员落库，重跑先删本场旧行
 * - L3：按议程项分组；张力等 Stage 3 节点沿决议或文本挂靠；挂不上进「其他」；节点守恒
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  parseSkeleton,
  mergeSkeletons,
  applyAgendaGroups,
  agendaDigests,
  runStage1,
  isThinOutput,
} from '../../../src/modules/meeting-notes/runs/staged/stage1.js';
import { pruneAgenda } from '../../../src/modules/meeting-notes/runs/staged/stage4.js';
import { resolveIdentities, persistStagedSkeleton } from '../../../src/modules/meeting-notes/runs/staged/stage15.js';
import { assembleTopicBriefs } from '../../../src/modules/meeting-notes/l3/topicCluster.js';
import type { TopicAssemblyInput, TopicBrief } from '../../../src/modules/meeting-notes/l3/topicTypes.js';

const refs = { people: { 'P:01': 'u-z' }, entities: {} };

describe('Stage 1 · 议程项解析', () => {
  it('解析 agendaItems、节点 topics 与 stances；悬空的 topics 去掉并记 issue', () => {
    const r = parseSkeleton(JSON.stringify({
      agendaItems: [{ localId: 't1', title: '供应商报价', anchorTurns: [1] }],
      decisions: [{ localId: 'D1', title: '选 A 供应商', anchorTurns: [1], topics: ['T1', 'T9'] }],
      stances: [{ localId: 'S1', person: { name: '张三', refId: 'P:01' }, stance: '反对', text: '担心 A 交付慢', anchorTurns: [2], topic: 'T1' }],
      claims: [{ localId: 'K1', text: 'A 报价低 10%', anchorTurns: [1], topics: 'T1' }],
    }), refs);
    expect(r.ok).toBe(true);
    expect(r.skeleton.agendaItems).toEqual([expect.objectContaining({ localId: 'T1', title: '供应商报价' })]);
    expect(r.skeleton.decisions[0].topics).toEqual(['T1']);
    expect(r.issues.some((x) => x.includes('T9'))).toBe(true);
    expect(r.skeleton.stances![0]).toMatchObject({ stance: 'oppose', person: { name: '张三', refId: 'P:01' }, topics: ['T1'], reported: false });
    expect(r.skeleton.claims[0].topics).toEqual(['T1']);
  });

  it('没有归属人的立场丢弃（person 必填）', () => {
    const r = parseSkeleton(JSON.stringify({ stances: [{ localId: 'S1', stance: 'support', text: '同意', anchorTurns: [1] }] }), refs);
    expect(r.skeleton.stances).toEqual([]);
    expect(r.issues[0]).toMatch(/stances\[0\]/);
  });

  it('跨段合并：同名议程项合并并重映射节点 topics；没有节点挂靠的议程项丢弃', () => {
    const seg1 = parseSkeleton(JSON.stringify({
      agendaItems: [{ localId: 'T1', title: '季度预算', anchorTurns: [1] }, { localId: 'T2', title: '空议程', anchorTurns: [2] }],
      decisions: [{ localId: 'D1', title: '预算加 10%', anchorTurns: [1], topics: ['T1'] }],
    }), refs).skeleton;
    const seg2 = parseSkeleton(JSON.stringify({
      agendaItems: [{ localId: 'T1', title: '季度预算', anchorTurns: [5] }, { localId: 'T2', title: '招聘计划', anchorTurns: [6] }],
      commitments: [{ localId: 'C1', text: '王五出预算表', owner: { name: '王五', refId: null }, anchorTurns: [5], topics: ['T1'] }],
      claims: [{ localId: 'K1', text: '现有 3 个空缺', anchorTurns: [6], topics: ['T2'] }],
    }), refs).skeleton;
    const m = mergeSkeletons([seg1, seg2]);
    expect(m.agendaItems!.map((t) => t.title)).toEqual(['季度预算', '招聘计划']);
    const budget = m.agendaItems!.find((t) => t.title === '季度预算')!;
    expect(budget.anchorTurns).toEqual([1, 5]);
    expect(m.decisions[0].topics).toEqual([budget.localId]);
    expect(m.commitments[0].topics).toEqual([budget.localId]);
    expect(m.claims[0].topics).toEqual([m.agendaItems!.find((t) => t.title === '招聘计划')!.localId]);
  });

  it('applyAgendaGroups：按分组合并、未提到的保留、按首个 turn 重新编号并重映射', () => {
    const sk = parseSkeleton(JSON.stringify({
      agendaItems: [
        { localId: 'T1', title: '贴息价格', anchorTurns: [9] },
        { localId: 'T2', title: '费率谈判', anchorTurns: [3] },
        { localId: 'T3', title: '数据合作', anchorTurns: [1] },
      ],
      decisions: [{ localId: 'D1', title: '费率 1.4', anchorTurns: [3], topics: ['T2'] }],
      claims: [{ localId: 'K1', text: '价格两月一变', anchorTurns: [9], topics: ['T1', 'T2'] }, { localId: 'K2', text: '有发票数据', anchorTurns: [1], topics: ['T3'] }],
    }), refs).skeleton;
    expect(agendaDigests(sk)[0].samples[0]).toMatch(/^事实：/);
    applyAgendaGroups(sk, [{ title: '贴息费率', members: ['T1', 'T2', 'T404'] }, { title: '重复', members: ['T1'] }]);
    expect(sk.agendaItems!.map((t) => [t.localId, t.title])).toEqual([['T01', '数据合作'], ['T02', '贴息费率']]);
    expect(sk.agendaItems![1].anchorTurns).toEqual([3, 9]);
    expect(sk.decisions[0].topics).toEqual(['T02']);
    expect(sk.claims[0].topics).toEqual(['T02']);
    expect(sk.claims[1].topics).toEqual(['T01']);
  });

  it('runStage1：议程项 ≥4 时多一次整理调用并应用；整理失败保留原议程项', async () => {
    const s0 = buildStage0({ content: '甲：第一件。\n乙：第二件。\n甲：第三件。\n乙：第四件。' });
    const out = JSON.stringify({
      agendaItems: [1, 2, 3, 4].map((n) => ({ localId: `T${n}`, title: `议程${'一二三四'[n - 1]}号事项`, anchorTurns: [n] })),
      claims: [1, 2, 3, 4].map((n) => ({ localId: `K${n}`, text: `事实${n}`, anchorTurns: [n], topics: [`T${n}`] })),
    });
    const ok = vi.fn(async (sys: string) => (sys.includes('议程整理器')
      ? JSON.stringify({ groups: [{ title: '合并事项', members: ['T01', 'T02', 'T03'] }, { title: '议程四号事项', members: ['T04'] }] })
      : out));
    const r = await runStage1({ llm: { completeWithSystem: ok } } as any, { title: 't', stage0: s0 });
    expect(r.stats.calls).toBe(2);
    expect(r.consolidation).toMatchObject({ before: 4, after: 2, error: null });
    expect(r.skeleton.agendaItems!.map((t) => t.title)).toEqual(['合并事项', '议程四号事项']);

    const bad = vi.fn(async (sys: string) => (sys.includes('议程整理器') ? 'oops' : out));
    const r2 = await runStage1({ llm: { completeWithSystem: bad } } as any, { title: 't', stage0: s0 });
    expect(r2.skeleton.agendaItems).toHaveLength(4);
    expect(r2.consolidation?.error).toMatch(/groups/);
  });

  it('偷懒输出：长段只回几个节点时换温度重试，两次取节点多的', async () => {
    expect(isThinOutput(3, 5000)).toBe(true);
    expect(isThinOutput(3, 800)).toBe(false);
    expect(isThinOutput(8, 5000)).toBe(false);
    const content = Array.from({ length: 70 }, (_, i) => `${i % 2 ? '乙' : '甲'}：这是第 ${i + 1} 句比较长的发言内容，用来凑出足够的段落长度以触发偷懒输出的判断。`).join('\n');
    const s0 = buildStage0({ content });
    let call = 0;
    const llm = vi.fn(async () => {
      call += 1;
      const n = call === 1 ? 1 : 6;
      return JSON.stringify({ claims: Array.from({ length: n }, (_, i) => ({ localId: `K${i + 1}`, text: `事实 ${call}-${i}`, anchorTurns: [i + 1] })) });
    });
    const r = await runStage1({ llm: { completeWithSystem: llm } } as any, { title: 't', stage0: s0, consolidateAgenda: false });
    expect(s0.segments).toHaveLength(1);
    expect(r.stats.thinRetries).toBe(1);
    expect(r.skeleton.claims).toHaveLength(6);
  });
});

describe('Stage 4 · pruneAgenda', () => {
  it('节点被丢后去掉悬空挂靠；议程项 anchor 无效时用节点 anchor；没有节点的议程项丢弃', () => {
    const s0 = buildStage0({ content: '甲：一。\n乙：二。\n甲：三。' });
    const sk: any = mergeSkeletons([parseSkeleton(JSON.stringify({
      agendaItems: [{ localId: 'T1', title: '甲事', anchorTurns: [99] }, { localId: 'T2', title: '乙事', anchorTurns: [2] }],
      claims: [{ localId: 'K1', text: '甲事实', anchorTurns: [1, 3], topics: ['T1'] }],
    }), refs).skeleton]);
    sk.claims[0].topics.push('T77');
    pruneAgenda(sk, s0);
    expect(sk.agendaItems).toHaveLength(1);
    expect(sk.agendaItems[0]).toMatchObject({ title: '甲事', anchorTurns: [1, 3] });
    expect(sk.claims[0].topics).toEqual([sk.agendaItems[0].localId]);
  });
});

describe('Stage 1.5 · 议程项 / 事实 / 立场落库', () => {
  it('migration 053 建四张表且已登记', () => {
    const sql = readFileSync(join(__dirname, '../../../src/modules/meeting-notes/migrations/053-meeting-agenda-items.sql'), 'utf8');
    for (const t of ['mn_agenda_items', 'mn_agenda_members', 'mn_claims', 'mn_stances']) expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${t}`);
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
    const src = readFileSync(join(__dirname, '../../../src/db/ensureMeetingNotesSchema.ts'), 'utf8');
    expect(src).toContain("'053-meeting-agenda-items.sql'");
  });

  it('先删本场 staged 旧行，再写事实 / 立场 / 议程项，成员覆盖所有挂靠节点', async () => {
    const s0 = buildStage0({
      content: '张三：预算要加。\n李四：我担心现金流。\n张三：王五出表。',
      people: [{ id: 'u-z', canonicalName: '张三', aliases: [] }, { id: 'u-l', canonicalName: '李四', aliases: [] }],
    });
    const sk = mergeSkeletons([parseSkeleton(JSON.stringify({
      agendaItems: [{ localId: 'T1', title: '季度预算', anchorTurns: [1] }],
      decisions: [{ localId: 'D1', title: '预算加 10%', anchorTurns: [1], topics: ['T1'], proposer: { name: '张三', refId: 'P:01' } }],
      commitments: [{ localId: 'C1', text: '王五出表', owner: { name: '王五', refId: null }, anchorTurns: [3], topics: ['T1'] }],
      claims: [{ localId: 'K1', text: '现金流紧', anchorTurns: [2], topics: ['T1'] }],
      stances: [{ localId: 'S1', person: { name: '李四', refId: null }, stance: 'concern', text: '担心现金流', anchorTurns: [2], topics: ['T1'] }],
    }), s0.refMap).skeleton]);
    const calls: Array<{ sql: string; params: any[] }> = [];
    const db: any = { query: vi.fn(async (sql: string, params: any[] = []) => { calls.push({ sql, params }); return { rows: [], rowCount: 1 }; }) };
    const r = await persistStagedSkeleton({ db }, {
      meetingId: '11111111-1111-1111-1111-111111111111', workspaceId: '22222222-2222-2222-2222-222222222222',
      runId: 'not-a-uuid', promptVersion: 'stage1@v3', resolved: resolveIdentities(sk, { stage0: s0 }),
    });
    expect(r.nodes).toMatchObject({ decisions: 1, commitments: 1, claims: 1, stances: 1, agendaItems: 1 });
    const idx = (re: RegExp) => calls.findIndex((c) => re.test(c.sql));
    expect(idx(/DELETE FROM mn_agenda_items/)).toBeLessThan(idx(/INSERT INTO mn_agenda_items/));
    expect(idx(/DELETE FROM mn_claims/)).toBeLessThan(idx(/INSERT INTO mn_claims/));
    const stance = calls.find((c) => /INSERT INTO mn_stances/.test(c.sql))!;
    expect(stance.params).toContain('李四');
    expect(stance.params).toContain('concern');
    expect(stance.params[11]).toBeNull(); // run_id 不是 uuid 时写 NULL
    const members = calls.find((c) => /INSERT INTO mn_agenda_members/.test(c.sql))!;
    expect(members.params[1].sort()).toEqual(['claim', 'commitment', 'decision', 'stance']);
    expect(new Set(members.params[0]).size).toBe(1);
  });
});

// ---------- L3 ----------

const M = '11111111-1111-4111-8111-111111111111';
const base = (over: Partial<TopicAssemblyInput>): TopicAssemblyInput => ({
  targetKind: 'meeting', targetId: M, title: '合作会',
  decisions: [], commitments: [], assumptions: [], questions: [], risks: [],
  judgments: [], tensions: [], counterfactuals: [], relations: [], ...over,
});

/** 议题视图里出现过的全部节点 id（守恒检查用） */
function shownIds(topics: TopicBrief[]): Set<string> {
  const ids = new Set<string>();
  for (const t of topics) {
    for (const f of t.backgroundFacts) ids.add(f.id);
    for (const d of t.decisions) { ids.add(d.id); for (const c of d.commitments) ids.add(c.id); }
    for (const s of t.stances) {
      for (const x of [...s.claims, ...s.positions, ...s.openQuestions, ...s.progress, ...(s.statements ?? []), ...(s.rejectedAlternatives ?? [])]) ids.add(x.id);
    }
    for (const q of t.openQuestions) ids.add(q.id);
    for (const r of t.risks) ids.add(r.id);
    for (const x of t.tensions ?? []) ids.add(x.id);
    for (const x of t.unattributed ?? []) ids.add(x.id);
  }
  return ids;
}

describe('L3 · 按议程项分组', () => {
  const input = base({
    decisions: [{ id: 'd1', title: '费率定 1.4', proposer_name: '银行', anchor_turns: [3] } as any],
    commitments: [{ id: 'c1', text: '易鑫出方案', state: 'on_track', raw_name: '易鑫', anchor_turns: [4] } as any],
    claims: [{ id: 'k1', text: '价格两月一变', anchor_turns: [3], speaker_name: '易鑫' }, { id: 'k2', text: '有以旧换新数据', anchor_turns: [8] }],
    stances: [
      { id: 's1', person_name: '易鑫', stance: 'support', text: '1.5 也能先合作', anchor_turns: [3] },
      { id: 's2', person_name: '上海分行', stance: 'proposal', text: '线下返佣', anchor_turns: [9] },
      { id: 's3', person_name: '易鑫', stance: 'oppose', text: '总部不建议线下返佣', anchor_turns: [9] },
    ],
    judgments: [{ id: 'j1', text: '价格战下先保量', author_name: '易鑫', anchor_turns: [3] } as any, { id: 'j2', text: '与任何事都无关的感想', anchor_turns: [] } as any],
    tensions: [
      { id: 't1', meeting_id: M, topic: '线下返佣 vs 总部合规', summary: '分行想返佣', between_names: ['上海分行', '易鑫'], moments: [{ turn: 9 }] },
      { id: 't2', meeting_id: M, topic: '费率高低', summary: null, between_names: [] },
    ],
    counterfactuals: [{ id: 'cf1', rejected_path: '零费率', rejected_at_decision_id: 'd1', anchor_turns: [3] } as any],
    relations: [
      { id: 'r1', src_type: 'mn.judgment', src_id: 'j1', dst_type: 'mn.decision', dst_id: 'd1', rel: 'abstracted_from', status: 'active' },
      { id: 'r2', src_type: 'mn.decision', src_id: 'd1', dst_type: 'mn.tension', dst_id: 't2', rel: 'contested_by', status: 'active' },
    ],
    agenda: {
      items: [
        { id: 'a1', ord: 1, title: '合作费率', anchor_turns: [3] },
        { id: 'a2', ord: 2, title: '上海分行线下返佣', anchor_turns: [9] },
        { id: 'a3', ord: 3, title: '数据合作', anchor_turns: [8] },
        { id: 'a4', ord: 4, title: '没有成员的议程项', anchor_turns: [] },
      ],
      members: [
        { agenda_item_id: 'a1', node_type: 'decision', node_id: 'd1' },
        { agenda_item_id: 'a1', node_type: 'commitment', node_id: 'c1' },
        { agenda_item_id: 'a1', node_type: 'claim', node_id: 'k1' },
        { agenda_item_id: 'a1', node_type: 'stance', node_id: 's1' },
        { agenda_item_id: 'a2', node_type: 'stance', node_id: 's2' },
        { agenda_item_id: 'a2', node_type: 'stance', node_id: 's3' },
        { agenda_item_id: 'a3', node_type: 'claim', node_id: 'k2' },
      ],
    },
  });
  const res = assembleTopicBriefs(input);

  it('议程项按会上顺序成卡，空议程项不出现，「其他」放最后', () => {
    expect(res.topics.map((t) => [t.kind, t.title])).toEqual([
      ['agenda', '合作费率'], ['agenda', '上海分行线下返佣'], ['agenda', '数据合作'], ['other', '其他'],
    ]);
    expect(res.topics[0].id).toBe('agenda-a1');
    expect(res.topics[2].minor).toBe(true);
    expect(res.topics[0].minor).toBe(false);
  });

  it('事实进背景、显式立场进各方立场；张力独立成块', () => {
    const fee = res.topics[0];
    expect(fee.backgroundFacts).toEqual([expect.objectContaining({ id: 'k1', kind: 'fact', speakerName: '易鑫' })]);
    const yx = fee.stances.find((s) => s.name === '易鑫')!;
    expect(yx.statements).toEqual([expect.objectContaining({ id: 's1', stance: 'support' })]);
    const rebate = res.topics[1];
    expect(rebate.stances.find((s) => s.name === '易鑫')!.stance).toBe('oppose');
    expect(rebate.stances.find((s) => s.name === '上海分行')!.stance).toBe('proposal');
    expect(rebate.tensions).toEqual([expect.objectContaining({ id: 't1', parties: ['上海分行', '易鑫'], anchors: [9] })]);
  });

  it('Stage 3 节点：沿决议继承（判断 / 被否方案 / contested_by 张力），否则按文本 + 轮次挂靠', () => {
    const fee = res.topics[0];
    expect(fee.tensions!.map((t) => t.id)).toEqual(['t2']);
    expect(fee.stances.find((s) => s.name === '易鑫')!.claims.map((c) => c.id)).toContain('j1');
    expect(fee.unattributed!.map((x) => x.id)).toContain('cf1');
    expect(res.topics[1].tensions!.map((t) => t.id)).toEqual(['t1']);
  });

  it('挂不上的进「其他」；守恒：展示的节点数 = 输入节点数', () => {
    expect(res.topics[3].unattributed!.map((x) => x.id)).toEqual(['j2']);
    const all = ['d1', 'c1', 'k1', 'k2', 's1', 's2', 's3', 'j1', 'j2', 't1', 't2', 'cf1'];
    expect([...shownIds(res.topics)].sort()).toEqual(all.sort());
  });

  it('没有议程项时走旧聚类；事实 / 立场进「其他」不单独成卡', () => {
    const old = assembleTopicBriefs({ ...input, agenda: null });
    expect(old.topics.every((t) => t.kind !== 'agenda')).toBe(true);
    const other = old.topics.filter((t) => t.kind === 'other');
    expect(other).toHaveLength(1);
    expect(other[0].backgroundFacts.map((f) => f.id).sort()).toEqual(['k1', 'k2']);
    expect(old.topics[old.topics.length - 1].kind).toBe('other');
  });
});

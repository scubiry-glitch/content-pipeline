/**
 * ADR-006 P3.1 · 每日焦点 & 每周复盘生成器快照与依赖失效单测（零 LLM）
 */
import { describe, it, expect } from 'vitest';
import { generatePlanningFromLedger } from '../../../src/modules/ceo/planning/generator.js';
import { applyDependencyInvalidation, BASIS_CHANGED_NOTICE } from '../../../src/modules/ceo/l4/incremental.js';

const FIXED_NOW = '2026-12-07T02:00:00.000Z';

const BASE_FIXTURE = {
  nowIso: FIXED_NOW,
  commitments: [
    {
      id: 'c-overdue',
      text: '完成推理层 3 家标的尽调包并提交投委会',
      owner_name: '陈默',
      person_id: 'p2',
      meeting_id: 'm1',
      state: 'slipped',
      progress: 0.4,
      due_at: '2026-12-01T00:00:00.000Z',
      overdue_days: 6,
      unowned: false,
      source: 'staged',
      updated_at: FIXED_NOW,
      evidence_at: FIXED_NOW,
      display_state: 'ok',
      confidentiality: 'internal' as const,
    },
    {
      id: 'c-soon',
      text: '与 LP 预沟通单笔上限 6000 万口径',
      owner_name: '林远',
      person_id: 'p1',
      meeting_id: 'm1',
      state: 'at_risk',
      progress: 0.2,
      due_at: '2026-12-10T00:00:00.000Z',
      overdue_days: null,
      unowned: false,
      source: 'staged',
      updated_at: FIXED_NOW,
      evidence_at: FIXED_NOW,
      display_state: 'ok',
      confidentiality: 'secret' as const,
    },
    {
      id: 'c-done',
      text: '整理基础利率基准表',
      owner_name: '周岚',
      person_id: 'p3',
      meeting_id: 'm1',
      state: 'done',
      progress: 1,
      due_at: '2026-12-02T00:00:00.000Z',
      overdue_days: null,
      unowned: false,
      source: 'staged',
      updated_at: FIXED_NOW,
      evidence_at: FIXED_NOW,
      display_state: 'ok',
      confidentiality: 'public' as const,
    },
  ],
  decisions: [
    {
      id: 'd-review',
      title: 'Q2 单笔投资上限锁定为 6000 万美元',
      rationale: '平衡头部份额与组合风险',
      meeting_id: 'm1',
      proposer_person_id: 'p1',
      proposer_name: '林远',
      is_current: true,
      needs_review: true,
      review_reason: 'assumption_falsified',
      source: 'staged',
      updated_at: FIXED_NOW,
      evidence_at: FIXED_NOW,
      display_state: 'ok',
      confidentiality: 'internal' as const,
    },
  ],
  assumptions: [
    {
      id: 'a-false',
      text: '下半年推理芯片供货缺口将维持 30% 以上',
      meeting_id: 'm1',
      grade: 'B',
      state: 'falsified',
      affected_decisions: ['d-review'],
      source: 'staged',
      updated_at: FIXED_NOW,
      evidence_at: FIXED_NOW,
      display_state: 'ok',
      confidentiality: 'internal' as const,
    },
  ],
  attention: [
    { week_start: '2026-12-07', project_id: 'proj-1', project_name: 'AI 基础设施', hours: 18, kind: 'deep_work' },
    { week_start: '2026-12-07', project_id: 'proj-2', project_name: 'LP 募资沟通', hours: 6, kind: 'meeting' },
  ],
};

describe('P3.1 · 每日焦点 / 每周复盘生成器快照与增量哈希', () => {
  it('固定账本数据生成确定性 3–5 条每日焦点与每周复盘草稿（快照锁定）', () => {
    const out = generatePlanningFromLedger(BASE_FIXTURE);

    expect(out.dailyFocus.length).toBeGreaterThanOrEqual(3);
    expect(out.dailyFocus.length).toBeLessThanOrEqual(5);
    expect(out.highestConfidentiality).toBe('secret');
    expect(out.meta.display_state).toBe('ok');

    expect({
      focus: out.dailyFocus.map((f) => ({
        rank: f.rank,
        priority: f.priority,
        category: f.category,
        title: f.title,
        confidentiality: f.confidentiality,
        dependsOnIds: f.dependsOnIds,
      })),
      scorecard: out.weeklyReview.commitmentScorecard,
      headline: out.weeklyReview.headline,
      attentionSummary: out.weeklyReview.attentionSummary,
      nextWeekFocus: out.weeklyReview.nextWeekFocus,
    }).toMatchInlineSnapshot(`
      {
        "attentionSummary": [
          {
            "hours": 18,
            "projectId": "proj-1",
            "projectName": "AI 基础设施",
            "sharePct": 75,
          },
          {
            "hours": 6,
            "projectId": "proj-2",
            "projectName": "LP 募资沟通",
            "sharePct": 25,
          },
        ],
        "focus": [
          {
            "category": "falsified_assumption",
            "confidentiality": "internal",
            "dependsOnIds": [
              "a-false",
            ],
            "priority": "P0",
            "rank": 1,
            "title": "前提已被证伪：下半年推理芯片供货缺口将维持 30% 以上",
          },
          {
            "category": "overdue_commitment",
            "confidentiality": "internal",
            "dependsOnIds": [
              "c-overdue",
            ],
            "priority": "P0",
            "rank": 2,
            "title": "跟进逾期承诺：完成推理层 3 家标的尽调包并提交投委会",
          },
          {
            "category": "decision_review",
            "confidentiality": "internal",
            "dependsOnIds": [
              "d-review",
            ],
            "priority": "P1",
            "rank": 3,
            "title": "决议待复核：Q2 单笔投资上限锁定为 6000 万美元",
          },
          {
            "category": "due_soon_commitment",
            "confidentiality": "secret",
            "dependsOnIds": [
              "c-soon",
            ],
            "priority": "P1",
            "rank": 4,
            "title": "临近到期承诺：与 LP 预沟通单笔上限 6000 万口径",
          },
          {
            "category": "attention_gap",
            "confidentiality": "internal",
            "dependsOnIds": [],
            "priority": "P2",
            "rank": 5,
            "title": "校准精力分配：「AI 基础设施」占比 75%",
          },
        ],
        "headline": "本周涉及 3 项承诺，其中 1 项已兑现。1 项决议待复核或已变更，1 个前提已证伪。",
        "nextWeekFocus": [],
        "scorecard": {
          "atRisk": 1,
          "cancelled": 0,
          "done": 1,
          "onTrack": 0,
          "slipped": 1,
          "total": 3,
        },
      }
    `);

    // 输入顺序打乱但语义不变 → memberHash 严格一致（支持增量跳过）
    const shuffled = generatePlanningFromLedger({
      ...BASE_FIXTURE,
      commitments: [...BASE_FIXTURE.commitments].reverse(),
      attention: [...BASE_FIXTURE.attention].reverse(),
    });
    expect(shuffled.memberHash).toBe(out.memberHash);
  });

  it('依据变化后通过 P1.5 机制标 dirty，并在规划条目上显示「依据已变化」', () => {
    const out = generatePlanningFromLedger(BASE_FIXTURE);
    const records = out.dailyFocus.map((f) => ({
      id: f.id,
      axis: 'planning-daily-weekly',
      title: f.title,
      dependsOnIds: f.dependsOnIds,
    }));

    const updated = applyDependencyInvalidation(records, {
      changedIds: ['a-false'],
      retractedIds: ['a-false'],
    });
    const dirtyItems = updated.filter((r) => r.dirty);
    expect(dirtyItems.map((r) => r.id)).toEqual(['focus-asm-a-false']);
    expect(dirtyItems[0].basisChanged).toBe(true);
    expect(dirtyItems[0].basisNotice).toBe(BASIS_CHANGED_NOTICE);
    expect(updated.filter((r) => !r.dirty).length).toBe(records.length - 1);

    const invalidatedBundle = generatePlanningFromLedger({
      ...BASE_FIXTURE,
      basisChangedIds: ['a-false'],
    });
    expect(invalidatedBundle.basisChanged).toBe(true);
    const hit = invalidatedBundle.dailyFocus.find((f) => f.id === 'focus-asm-a-false');
    expect(hit?.basisChanged).toBe(true);
    expect(hit?.basisNotice).toBe(BASIS_CHANGED_NOTICE);
    expect(invalidatedBundle.weeklyReview.basisChanged).toBe(true);
    expect(invalidatedBundle.weeklyReview.basisNotice).toBe(BASIS_CHANGED_NOTICE);
  });
});

describe('规划采用业务日与已保存的取舍', () => {
  const nowIso = '2026-12-07T14:00:00Z'; // 悉尼 12 月 8 日
  const base = { nowIso, decisions: [], assumptions: [], attention: [], commitments: [] };
  const risk = { id: 'c1', text: '确认首发亮点', state: 'at_risk', meeting_id: 'm1', evidence_at: '2026-12-07T03:00:00Z' };

  it('按有效证据和交付日选焦点，归档补跑的更新时间不改变本周复盘', () => {
    const plan = generatePlanningFromLedger({ ...base, commitments: [
      risk, { ...risk, id: 'old', state: 'slipped', evidence_at: '2026-04-01', due_at: '2026-04-08', updated_at: nowIso },
      { ...risk, id: 'soon', state: 'on_track', evidence_at: '2026-04-01', due_at: '2026-12-10' },
    ] });
    expect(plan.dailyFocus.map(f => f.category)).toEqual(expect.arrayContaining(['at_risk_commitment', 'due_soon_commitment']));
    expect(plan.dailyFocus.flatMap(f => f.dependsOnIds)).not.toContain('old');
    expect(plan.weeklyReview.commitmentScorecard.total).toBe(2);
    expect(plan.weeklyReview.nextWeekFocus).toEqual([]);
  });

  it('按悉尼的周一切周，并由真实的下周截止日生成下周事项', () => {
    const plan = generatePlanningFromLedger({ ...base, nowIso: '2026-12-06T13:30:00Z', commitments: [
      { ...risk, state: 'on_track', due_at: '2026-12-15', evidence_at: '2026-12-06T13:05:00Z' },
    ] });
    expect(plan.weeklyReview.weekStart).toBe('2026-12-07');
    expect(plan.weeklyReview.nextWeekFocus.join('')).toContain('2026-12-15');
  });

  it('交办后安静等待，证据变动或回看日到达才重新出现', () => {
    const input = { ...base, commitments: [risk] };
    const card = generatePlanningFromLedger(input).dailyFocus[0];
    const item = { sourceKey: card.sourceKey, title: card.title, state: 'delegated' as const,
      owner: '项目组', reviewOn: '2026-12-10', weekStart: '2026-12-07', basisVersion: card.basisVersion,
      scopeId: null, confidentiality: 'internal' as const };
    const saved = { ...input, agenda: [item] };
    expect(generatePlanningFromLedger(saved).dailyFocus).toEqual([]);
    expect(generatePlanningFromLedger({ ...saved, nowIso: '2026-12-09T13:01:00Z' }).dailyFocus[0]?.category).toBe('follow_up');
    expect(generatePlanningFromLedger({ ...saved, commitments: [{ ...risk, state: 'done' }] }).dailyFocus[0]?.rationale).toContain('兑现');
    expect(generatePlanningFromLedger({ ...saved, agenda: [{ ...item, state: 'planned' }] }).agenda[0].state).toBe('planned');
  });

  it('上周已办结的事项只在有新依据时重新进入候选', () => {
    const sunday = { ...base, nowIso: '2026-12-06T01:00:00Z', commitments: [{ ...risk, evidence_at: '2026-12-06' }] };
    const [closed] = generatePlanningFromLedger(sunday).dailyFocus;
    const monday = { ...sunday, nowIso: '2026-12-07T01:00:00Z', priorCompletions: { [closed.sourceKey]: closed.basisVersion } };
    expect(generatePlanningFromLedger(monday).dailyFocus).toEqual([]);
    const changed = { ...sunday.commitments[0], evidence_at: '2026-12-07' };
    expect(generatePlanningFromLedger({ ...monday, commitments: [changed] }).dailyFocus[0].sourceKey).toBe(closed.sourceKey);
  });
});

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
      display_state: 'ok',
      confidentiality: 'internal' as const,
    },
  ],
  attention: [
    { project_id: 'proj-1', project_name: 'AI 基础设施', hours: 18, kind: 'deep_work' },
    { project_id: 'proj-2', project_name: 'LP 募资沟通', hours: 6, kind: 'meeting' },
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
            "category": "overdue_commitment",
            "confidentiality": "internal",
            "dependsOnIds": [
              "c-overdue",
            ],
            "priority": "P0",
            "rank": 1,
            "title": "跟进逾期承诺：完成推理层 3 家标的尽调包并提交投委会",
          },
          {
            "category": "falsified_assumption",
            "confidentiality": "internal",
            "dependsOnIds": [
              "a-false",
            ],
            "priority": "P0",
            "rank": 2,
            "title": "前提已被证伪：下半年推理芯片供货缺口将维持 30% 以上",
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
        "headline": "本周核心信号：1 项逾期承诺、1 条证伪假设、1 项待复核/变更决议",
        "nextWeekFocus": [
          "[P0] 跟进逾期承诺：完成推理层 3 家标的尽调包并提交投委会",
          "[P0] 前提已被证伪：下半年推理芯片供货缺口将维持 30% 以上",
          "[P1] 决议待复核：Q2 单笔投资上限锁定为 6000 万美元",
        ],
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

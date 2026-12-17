// A5.2 目标看板 + 全局聚合（未解高张力、待核查事实）单元测试
// 验收：App 2 聚合输出准确；CEO 模块只经 content-library/index 公开接口读取，不直连 content_* 表
import { describe, it, expect } from 'vitest';
import {
  buildGoalBoardAndAggregate,
  type GoalBoardProjectionInput,
} from '../../../src/modules/content-library/ceoBridge/goalBoard.js';
import { getCeoPlanningGoalBoard } from '../../../src/modules/ceo/planning/goalBoard.js';

function sampleInput(): GoalBoardProjectionInput {
  return {
    domains: [{ id: 'd1', name: '金融合作', subjectIds: ['s1'] }],
    subjects: [{ id: 's1', name: '江苏银行' }],
    lines: [
      {
        key: 'line-1',
        label: '江苏银行支付通道合作',
        subjectIds: ['s1'],
        memberCount: 6,
        status: 'active',
        flags: ['active', 'okr_candidate'],
        signal: { count: 6, high: 3, score5: 4.5, tier: 'high' },
        content: { qualified: true, reasons: [] },
      },
      {
        key: 'line-2',
        label: '授信定价口径争议',
        subjectIds: ['s1'],
        memberCount: 2,
        status: 'dirty',
        flags: ['dirty', 'split_review'],
        signal: { count: 2, high: 1, score5: 3.1, tier: 'mid' },
        content: { qualified: false, reasons: ['证据厚度不足'] },
      },
    ],
    goals: new Map([
      ['line-1', { goal: '2026Q4 完成全量签约', confirmed: true, updatedAt: '2026-12-08T00:00:00Z' }],
    ]),
    assetEnrichments: [
      {
        assetId: 'doc-1',
        title: '江苏银行方案评估',
        at: '2026-12-01T00:00:00Z',
        lineKeys: ['line-1'],
        factCheck: {
          status: 'disputed',
          claims: [
            { claim: '首批覆盖率可达 80%', status: 'unverified' },
            { claim: '已完成接口联调', status: 'verified' },
          ],
        },
        consensusMap: {
          divergences: [{ topic: '分润比例', summary: '业务与风控对费率下限存在分歧' }],
        },
      },
    ],
    meta: { source: 'staged', freshness: '2026-12-08T00:00:00Z', display_state: 'ok', proposed_relation_count: 0 },
  };
}

describe('A5.2 App 2 目标看板与全局聚合计算', () => {
  it('生成带已确认目标、领域归属与风险警示的目标看板', () => {
    const out = buildGoalBoardAndAggregate(sampleInput());
    expect(out.goalBoard).toHaveLength(2);
    const l1 = out.goalBoard.find((g) => g.lineKey === 'line-1')!;
    const l2 = out.goalBoard.find((g) => g.lineKey === 'line-2')!;
    expect(l1.goal).toBe('2026Q4 完成全量签约');
    expect(l1.goalConfirmed).toBe(true);
    expect(l1.domainName).toBe('金融合作');
    expect(l1.riskAlerts).toEqual([]);

    expect(l2.goal).toBeNull();
    expect(l2.riskAlerts).toContain('脏归属待清理');
    expect(l2.riskAlerts).toContain('疑似分裂待合并');
    expect(l2.riskAlerts).toContain('证据厚度不足');
  });

  it('聚合未解高张力（含分歧与脏/分裂线）及待核查事实（跳过已核实条目）', () => {
    const out = buildGoalBoardAndAggregate(sampleInput());
    expect(out.unresolvedTensions.some((t) => t.title.includes('分润比例'))).toBe(true);
    expect(out.unresolvedTensions.some((t) => t.lineKey === 'line-2')).toBe(true);

    expect(out.pendingFactChecks).toHaveLength(1);
    expect(out.pendingFactChecks[0].claim).toBe('首批覆盖率可达 80%');
    expect(out.pendingFactChecks[0].status).toBe('unverified');
  });

  it('CEO 侧入口通过注入的 App 2 公开读取函数返回目标看板，空工作区安全降级', async () => {
    const mockReader = async () => buildGoalBoardAndAggregate(sampleInput());
    const result = await getCeoPlanningGoalBoard({} as any, '61307c1b-f493-45d2-803d-1250ad26c14c', {}, mockReader);
    expect(result.goalBoard).toHaveLength(2);
    expect(result.pendingFactChecks).toHaveLength(1);

    const empty = await getCeoPlanningGoalBoard({} as any, null, {}, mockReader);
    expect(empty.goalBoard).toEqual([]);
    expect(empty.meta.display_state).toBe('empty');
  });
});

it('规划引用锁定可见版本和账本，不覆盖已确认的目标', () => {
  const input = sampleInput();
  const ref = { lineId: 'line:123', version: 'v1', ledgerIds: ['commitment:c'] };
  const out = buildGoalBoardAndAggregate({ ...input, references: new Map([['line-1', ref]]) });
  expect(out.goalBoard.find(g => g.lineKey === 'line-1')).toMatchObject({
    reference: ref, goalConfirmed: true, goal: input.goals.get('line-1')!.goal,
  });
  expect(out.goalBoard.find(g => g.lineKey === 'line-2')?.reference).toBeUndefined();
});

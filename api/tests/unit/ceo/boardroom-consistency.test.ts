/**
 * 董事会 · 口径一致性审查（CEO 房间标志 AI 功能 P5-5）
 */
import { describe, it, expect } from 'vitest';
import {
  buildConsistencyAudit,
  parseConsistencyLlm,
  consistencyMemberHash,
  type ConsistencyFacts,
} from '../../../src/modules/ceo/rooms/boardroom/consistency.js';
import { roomOfAxis } from '../../../src/modules/ceo/l4/dirty.js';

const facts: ConsistencyFacts = {
  latestBrief: { id: 'b2', boardSession: '2026 Q4', version: 2, date: '2026-12-07', tocTitles: ['增长概览', '贵阳旅居推进'] },
  previousBrief: { id: 'b1', boardSession: '2026 Q3', version: 1, date: '2026-09-15', tocTitles: ['美租续约', '支付架构'] },
  supersededDecisions: [
    { id: 'd1', title: '账务体系走银行账户不再用理房通', date: '2026-09-03', meetingId: 'm1', meetingTitle: '账务讨论', isCurrent: false, needsReview: false, supersededByTitle: '恢复理房通对接' },
  ],
  recentDecisions: [
    { id: 'd2', title: '贵阳旅居一月试运营', date: '2026-11-24', meetingId: 'm2', meetingTitle: '贵阳旅居', isCurrent: true, needsReview: false },
  ],
  repeatedConcerns: [
    { id: 'c1', directorName: '林雾', role: 'LP', topic: '美租定价模型反复调整 5 次仍未收敛', raisedCount: 5, raisedAt: '2026-11-20' },
  ],
  lateCommitments: [
    { id: 'l1', text: '交付压力测试报告', ownerName: '赵一濛', overdueDays: 42, meetingId: 'm3', meetingTitle: '风控会', meetingDate: '2026-10-10' },
  ],
};

describe('Boardroom · ConsistencyAudit 纯函数', () => {
  it('生成反复未结关切、决策改口、逾期承诺 3 类发现（简报覆盖漂移已下线）', () => {
    const audit = buildConsistencyAudit(facts);
    const kinds = audit.findings.map((f) => f.kind);
    expect(kinds).toEqual(expect.arrayContaining([
      'repeated_unanswered_concerns', 'decision_reversal', 'overdue_commitments_exposure',
    ]));
    // G-B10-5：前 3 字子串匹配的漂移判定系统性误报，换方法前不再产出
    expect(kinds).not.toContain('brief_coverage_drift');
    expect(audit.totals.latestSession).toBe('2026 Q4 v2');
  });

  it('解析 LLM 口径错位、最尖锐追问与 3 个自问', () => {
    const parsed = parseConsistencyLlm(JSON.stringify({
      headline: '美租定价改了5次简报却只字未提',
      mismatches: [{ topic: '支付架构', saidBefore: '不用理房通', realityNow: '实际仍在对接理房通' }],
      toughestSentence: { director: '林雾', quote: '美租 IRR 到底以哪一版为准？' },
      questions: [{ q: '为何最新简报漏掉了 5 次被追问的美租定价？', finding: 'brief_coverage_drift' }],
    }));
    expect(parsed?.mismatches).toHaveLength(1);
    expect(parsed?.toughestSentence?.director).toBe('林雾');
    expect(parsed?.questions).toHaveLength(1);
  });

  it('指纹稳定且归属 boardroom 房间', () => {
    expect(consistencyMemberHash(facts)).toBe(consistencyMemberHash({ ...facts }));
    expect(roomOfAxis('boardroom-consistency')).toBe('boardroom');
  });
});

/**
 * 作战室 · 事前验尸（CEO 房间标志 AI 功能 P5-4）
 */
import { describe, it, expect } from 'vitest';
import {
  buildPremortemAudit,
  parsePremortemLlm,
  premortemMemberHash,
  type PremortemFacts,
} from '../../../src/modules/ceo/rooms/war-room/premortem.js';
import { roomOfAxis } from '../../../src/modules/ceo/l4/dirty.js';

const facts: PremortemFacts = {
  windowWeeks: 12,
  cases: [
    {
      meetingId: 'm1', meetingTitle: '贵阳旅居合作拍板', meetingDate: '2026-11-24',
      decisions: [{ id: 'd1', title: '总投资3000万建生活馆', rationale: '打样', proposerName: '张三', needsReview: true, weakestAssumptionGrade: 'weak' }],
      counterfactuals: [
        { id: 'cf1', rejectedPath: '先轻资产租赁试点不重资产投入', trackingNote: null },
        { id: 'cf2', rejectedPath: '与本地酒管合资分摊成本', trackingNote: null },
      ],
      tensions: [{ id: 't1', topic: '投资回收期', intensity: 0.85, summary: '财务担心淡季空置率' }],
      silences: [{ personName: '李四', anomalyScore: 0.9, state: 'silent' }, { personName: '王五', anomalyScore: 0.8, state: 'silent' }],
    },
  ],
};

describe('WarRoom · Premortem 纯函数', () => {
  it('按摩擦密度锁定主验尸决策场，并生成高摩擦/被否方案/异常沉默/薄弱假设 4 类发现', () => {
    const audit = buildPremortemAudit(facts);
    expect(audit.target?.meetingId).toBe('m1');
    expect(audit.target?.silentPeople).toEqual(['李四', '王五']);
    expect(audit.findings.map((f) => f.kind)).toEqual(expect.arrayContaining([
      'high_friction_decision', 'counterfactual_shadow', 'silent_stakeholders', 'weak_assumption_warning',
    ]));
  });

  it('解析事前验尸 LLM JSON（含代码块容错）', () => {
    const parsed = parsePremortemLlm('```json\n{"headline":"3000万重投入缺淡季兜底","failureModes":[{"title":"淡季现金流断档","cause":"只按避暑季测算"}],"strongerRejected":"轻资产试点更稳","questions":[{"q":"李四为何全程沉默？","finding":"silent_stakeholders"}]}\n```');
    expect(parsed?.headline).toBe('3000万重投入缺淡季兜底');
    expect(parsed?.failureModes).toHaveLength(1);
    expect(parsed?.questions).toHaveLength(1);
  });

  it('指纹与顺序无关；归属 war-room 房间', () => {
    const h1 = premortemMemberHash(facts);
    const h2 = premortemMemberHash({
      ...facts,
      cases: [{ ...facts.cases[0], counterfactuals: [...facts.cases[0].counterfactuals].reverse() }],
    });
    expect(h1).toBe(h2);
    expect(roomOfAxis('war-room-premortem')).toBe('war-room');
  });
});

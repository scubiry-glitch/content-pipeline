/**
 * 作战室 · 事前验尸（CEO 房间标志 AI 功能 P5-4）
 */
import { describe, it, expect } from 'vitest';
import {
  buildPremortemAudit,
  parsePremortemLlm,
  premortemMemberHash,
  PREMORTEM_BASELINE_MIN_WEEKS,
  type PremortemFacts,
} from '../../../src/modules/ceo/rooms/war-room/premortem.js';
import { roomOfAxis } from '../../../src/modules/ceo/l4/dirty.js';
import { collectPremortemFacts } from '../../../src/modules/ceo/rooms/war-room/premortemRun.js';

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

  describe('G-R2 · high 要和本工作区基线比，不再恒定', () => {
    const sev = (f: PremortemFacts, kind: string) => buildPremortemAudit(f).findings.find((x) => x.kind === kind)?.severity;
    // m1 的分歧密度 = 2 条被否方案 ×2 + 1 处张力 ×2 + 2 条沉默 = 8
    const baseline = (scores: number[], spanWeeks = 10) => ({
      spanWeeks,
      items: [{ meetingId: 'm1', score: 8 }, ...scores.map((score, i) => ({ meetingId: `b${i}`, score }))],
    });
    const manyCfs = {
      ...facts.cases[0],
      counterfactuals: Array.from({ length: 6 }, (_, i) => ({ id: `cf${i}`, rejectedPath: `方案${i}`, trackingNote: null })),
    };

    it('没有基线：最高 medium（旧实现只要有决策会就恒定 high）', () => {
      expect(sev(facts, 'high_friction_decision')).toBe('medium');
      expect(buildPremortemAudit(facts).findings.some((f) => f.severity === 'high')).toBe(false);
    });

    it('主会议分歧密度高于基线 P75 且历史足够：high', () => {
      expect(PREMORTEM_BASELINE_MIN_WEEKS).toBe(8);
      expect(sev({ ...facts, baseline: baseline([1, 2, 2, 3, 3, 4]) }, 'high_friction_decision')).toBe('high');
    });

    it('主会议属于常见水平：medium', () => {
      expect(sev({ ...facts, baseline: baseline([6, 8, 9, 10, 12, 14]) }, 'high_friction_decision')).toBe('medium');
    });

    it('历史不足 8 周：即使高于 P75 也最高 medium', () => {
      expect(sev({ ...facts, baseline: baseline([1, 2, 2, 3, 3, 4], 5) }, 'high_friction_decision')).toBe('medium');
    });

    it('被否方案 ≥5 只有在主会议属于异常时才是 high', () => {
      const f = { ...facts, cases: [manyCfs] };
      expect(sev(f, 'counterfactual_shadow')).toBe('medium');
      expect(sev({ ...f, baseline: baseline([1, 2, 2, 3, 3, 4]) }, 'counterfactual_shadow')).toBe('high');
      expect(sev({ ...f, baseline: baseline([6, 8, 9, 10, 12, 14]) }, 'counterfactual_shadow')).toBe('medium');
    });

    it('沉默 ≥2 人同理', () => {
      expect(sev(facts, 'silent_stakeholders')).toBe('medium');
      expect(sev({ ...facts, baseline: baseline([1, 2, 2, 3, 3, 4]) }, 'silent_stakeholders')).toBe('high');
    });

    it('文案说明比较结果，不再只写"分歧密度最高"', () => {
      const hi = buildPremortemAudit({ ...facts, baseline: baseline([1, 2, 2, 3, 3, 4]) }).findings[0].text;
      expect(hi).toMatch(/高于本工作区近 12 周 75% 的决策会/);
      const thin = buildPremortemAudit(facts).findings.find((x) => x.kind === 'high_friction_decision')!.text;
      expect(thin).toMatch(/历史不足/);
    });

    it('基线变化会改变指纹（触发重算以更新严重度）', () => {
      expect(premortemMemberHash({ ...facts, baseline: baseline([1, 2]) }))
        .not.toBe(premortemMemberHash({ ...facts, baseline: baseline([1, 2, 9]) }));
    });
  });

  it('G-R2 · 取数：最密集 4 场进入预演，窗口内全部决策会进入基线', async () => {
    const now = new Date('2026-12-11T00:00:00Z');
    const wk = (n: number) => new Date(now.getTime() - n * 7 * 86_400_000).toISOString();
    const rows = [
      { meeting_id: 'a', meeting_title: 'A', meeting_date: wk(1), dec_cnt: 1, cf_cnt: 0, t_cnt: 0, s_cnt: 1 },
      { meeting_id: 'b', meeting_title: 'B', meeting_date: wk(2), dec_cnt: 1, cf_cnt: 3, t_cnt: 1, s_cnt: 0 },
      { meeting_id: 'c', meeting_title: 'C', meeting_date: wk(3), dec_cnt: 1, cf_cnt: 1, t_cnt: 0, s_cnt: 0 },
      { meeting_id: 'd', meeting_title: 'D', meeting_date: wk(9), dec_cnt: 1, cf_cnt: 0, t_cnt: 2, s_cnt: 2 },
      { meeting_id: 'e', meeting_title: 'E', meeting_date: wk(4), dec_cnt: 1, cf_cnt: 0, t_cnt: 0, s_cnt: 0 },
      { meeting_id: 'f', meeting_title: 'F', meeting_date: wk(5), dec_cnt: 1, cf_cnt: 1, t_cnt: 1, s_cnt: 1 },
    ];
    const db = { query: async (sql: string) => (sql.includes('FROM v_mn_meeting m') ? { rows } : { rows: [] }) };
    const f = await collectPremortemFacts(db, 'ws-1', { now });
    expect(f.cases.map((c) => c.meetingId)).toEqual(['b', 'd', 'f', 'c']); // b、d 同为 8，按日期新者在前
    expect(f.baseline?.items).toHaveLength(6);
    expect(f.baseline?.items.find((i) => i.meetingId === 'b')?.score).toBe(8);
    expect(f.baseline?.spanWeeks).toBe(9);
  });
});

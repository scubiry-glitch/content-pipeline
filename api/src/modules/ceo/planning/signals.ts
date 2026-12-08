import { createHash } from 'node:crypto';
import { planningDay, type planningPeriod } from './calendar.js';
import type { DailyFocusItem, PlanningLedgerInput, PlanningDependencyRef } from './types.js';

type Period = ReturnType<typeof planningPeriod>;
export type Signal = Omit<DailyFocusItem, 'rank' | 'basisChanged' | 'basisNotice'> & {
  eligible: boolean;
  sortDay: string;
  outcome: string | null;
  /** 可执行度权重：2 = 有明确截止日或非普通近期承诺；1 = 具名真人无截止日；0 = 占位符/无主且无截止日 */
  actionability?: number;
};

const PLACEHOLDER_OWNER_RE = /^(说话人|Speaker|未知|匿名|待定|挂名|待确认|机主|全团队|双方)/i;

export function isPlaceholderOwnerName(name?: string | null): boolean {
  const s = (name ?? '').trim();
  return !s || PLACEHOLDER_OWNER_RE.test(s);
}

export function fingerprint(fields: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

export function ledgerSignals(input: PlanningLedgerInput, period: Period): Signal[] {
  const signals: Signal[] = [];
  type Row = (PlanningLedgerInput['commitments'] | PlanningLedgerInput['decisions'] | PlanningLedgerInput['assumptions'])[number];
  function record(row: Row, type: PlanningDependencyRef['type'], label: string, personId: string | null,
    material: unknown[], fields: Pick<Signal, 'priority' | 'category' | 'title' | 'rationale' | 'actionHint' | 'id' | 'eligible'>,
    sortDay?: string, outcome: string | null = null) {
    const evidenceDay = planningDay(row.evidence_at);
    const confidentiality = row.confidentiality ?? 'internal';
    const meetingId = row.evidence_meeting_id ?? row.meeting_id ?? null;
    const signal: Signal = { ...fields, sourceKey: type + ':' + row.id, evidenceDay: evidenceDay || null,
      basisVersion: fingerprint([label, row.evidence_at, meetingId, row.evidence_id, personId, ...material]),
      sortDay: sortDay || evidenceDay, confidentiality, outcome, dependsOnIds: [row.id],
      dependencies: [{ type, id: row.id, label, meetingId, personId, confidentiality }] };
    signals.push(signal);
    return signal;
  }
  function recent(day: string) { return day >= period.recentStart && day <= period.today; }

  for (const c of input.commitments) {
    const due = planningDay(c.due_at);
    const evidence = planningDay(c.evidence_at);
    const owner = c.owner_name || '待确认';
    const closed = c.state === 'done' || c.state === 'cancelled';
    const label = c.text.slice(0, 100);
    let category: Signal['category'] = 'recent_commitment';
    let title = '跟进会议承诺：' + label;
    let actionHint = '确认本周需要推进的结果';
    let priority: Signal['priority'] = 'P2';
    let sortDay = evidence;
    let id = 'focus-cmt-' + c.id;
    if (due && due < period.today) {
      category = 'overdue_commitment';
      title = '跟进逾期承诺：' + label;
      actionHint = '核对交付结果及阻塞点';
      priority = 'P0';
      if (due > sortDay) sortDay = due;
    } else if (due && due <= period.dueSoonEnd) {
      category = 'due_soon_commitment';
      title = '临近到期承诺：' + label;
      actionHint = '与负责人确认交付安排';
      priority = 'P1';
      id = 'focus-due-' + c.id;
    } else if (c.state === 'at_risk' || c.state === 'slipped') {
      category = 'at_risk_commitment';
      title = '承诺有风险：' + label;
      actionHint = '确认阻塞点，并约定下次跟进时间';
      priority = 'P1';
    }
    const eligible = !closed && (recent(evidence) || (due >= period.recentStart && due <= period.dueSoonEnd));
    const hasRealOwner = !isPlaceholderOwnerName(c.owner_name);
    const actionability = due || category !== 'recent_commitment' ? 2 : hasRealOwner ? 1 : 0;
    const signal = record(c, 'mn.commitment', c.text, c.person_id ?? null, [c.state, c.progress, due, owner], {
      id, category, title, priority, actionHint, eligible,
      rationale: [`负责人 ${owner}`, due ? `截止 ${due}` : '未约定截止日',
        c.state === 'at_risk' && category !== 'at_risk_commitment' ? '账本标记有风险' : ''].filter(Boolean).join(' · '),
    }, sortDay, c.state === 'done' ? '账本已记录兑现' : c.state === 'cancelled' ? '账本已记录取消' : null);
    signal.actionability = actionability;
    if (c.planning_members) {
      signal.dependsOnIds = c.planning_members.map(member => member.id);
      signal.dependencies = c.planning_members.map(member => ({ type: 'mn.commitment', id: member.id, label: member.text,
        meetingId: member.evidence_meeting_id ?? member.meeting_id ?? null, personId: member.person_id ?? null,
        confidentiality: member.confidentiality ?? 'internal' }));
      signal.basisVersion = fingerprint(c.planning_members.map(member => [member.id, member.text, member.evidence_at,
        member.evidence_id, member.state, member.progress, planningDay(member.due_at), member.person_id, member.owner_name]));
    }
  }
  for (const d of input.decisions) {
    const replaced = d.is_current === false;
    record(d, 'mn.decision', d.title, d.proposer_person_id ?? null, [replaced, d.needs_review, d.review_reason], {
      id: 'focus-dec-' + d.id, category: 'decision_review', priority: 'P1',
      title: (replaced ? '决议已变更：' : '决议待复核：') + d.title.slice(0, 100),
      eligible: (replaced || !!d.needs_review) && recent(planningDay(d.evidence_at)),
      rationale: d.review_reason || (replaced ? '原决议已有替代方案' : '账本记录了待复核事项'),
      actionHint: '确认后续执行是否需要调整',
    });
  }
  for (const a of input.assumptions) {
    const affected = [...(a.affected_decisions ?? [])].sort();
    record(a, 'mn.assumption', a.text, null, [a.grade, a.state, affected], {
      id: 'focus-asm-' + a.id, category: 'falsified_assumption', priority: 'P0',
      title: '前提已被证伪：' + a.text.slice(0, 100),
      eligible: a.state === 'falsified' && recent(planningDay(a.evidence_at)),
      rationale: affected.length ? `影响 ${affected.length} 项决议` : '原前提不再成立',
      actionHint: '复核依赖这个前提的决定',
    });
  }
  return signals;
}

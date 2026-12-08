import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { BASIS_CHANGED_NOTICE, computeMemberHash } from '../l4/incremental.js';
import { planningDay, planningPeriod } from './calendar.js';
import { fingerprint, ledgerSignals, type Signal } from './signals.js';
import type { ConfidentialityLevel, DailyFocusItem, PlanningBundle, PlanningLedgerInput } from './types.js';

export function normalizeConfidentiality(value?: string | null): ConfidentialityLevel {
  return value === 'public' || value === 'secret' ? value : 'internal';
}

export function maxConfidentiality(levels: Iterable<ConfidentialityLevel>): ConfidentialityLevel {
  const set = new Set(levels);
  if (set.has('secret')) return 'secret';
  return set.size && !set.has('internal') ? 'public' : 'internal';
}

function attentionForWeek(input: PlanningLedgerInput, weekStart: string) {
  const projects = new Map<string, { projectId: string | null; projectName: string; hours: number }>();
  let total = 0;
  for (const row of input.attention) {
    if (planningDay(row.week_start) !== weekStart || !(Number(row.hours) > 0)) continue;
    const key = row.project_id ?? row.project_name ?? 'unassigned';
    const area = projects.get(key) ?? { projectId: row.project_id ?? null, projectName: row.project_name || '未归属项目', hours: 0 };
    total += Number(row.hours);
    area.hours += Number(row.hours);
    projects.set(key, area);
  }
  return [...projects.values()].sort((a, b) => b.hours - a.hours || a.projectName.localeCompare(b.projectName))
    .map(a => ({ ...a, hours: Math.round(a.hours * 10) / 10, sharePct: Math.round(100 * a.hours / total) }));
}

export function generatePlanningFromLedger(input: PlanningLedgerInput): Omit<PlanningBundle, 'cached' | 'dirty'> {
  const period = planningPeriod(input.nowIso);
  const { today, weekStart, weekEnd } = period;
  const inWeek = (day: string) => day >= weekStart && day <= weekEnd;
  const changed = new Set(input.basisChangedIds ?? []);
  const signals = ledgerSignals(input, period);
  const attentionSummary = attentionForWeek(input, weekStart);
  const top = attentionSummary[0];
  if (top && top.sharePct >= 50) {
    const key = top.projectId ?? top.projectName;
    signals.push({ sourceKey: 'attention:' + key, id: 'focus-att-' + key, priority: 'P2', category: 'attention_gap',
      title: `校准精力分配：「${top.projectName}」占比 ${top.sharePct}%`, rationale: `本周已投入 ${top.hours} 小时`,
      actionHint: '核对本周投入与项目优先级', eligible: true, evidenceDay: weekStart, sortDay: weekStart,
      basisVersion: fingerprint([weekStart, top]), confidentiality: 'internal', outcome: null, dependsOnIds: [], dependencies: [] });
  }

  const sources = new Map(signals.map(s => [s.sourceKey, s]));
  for (const signal of signals) {
    for (const dep of signal.dependencies) sources.set(dep.type + ':' + dep.id, signal);
  }
  const agenda = (input.agenda ?? []).map(item => {
    const source = sources.get(item.sourceKey);
    const currentBasisVersion = source?.basisVersion ?? (item.sourceKey.startsWith('mn.') ? 'withdrawn' : item.basisVersion);
    return { ...item, currentBasisVersion,
      confidentiality: maxConfidentiality([item.confidentiality, source?.confidentiality ?? item.confidentiality]) };
  });
  const selected = new Set(agenda.map(item => sources.get(item.sourceKey)?.sourceKey ?? item.sourceKey));
  const candidates = signals.filter(s => s.eligible && !selected.has(s.sourceKey)
    && !s.dependencies.some(dep => input.priorCompletions?.[dep.type + ':' + dep.id] === s.basisVersion));
  for (const item of agenda) {
    if (item.state === 'done') continue;
    const basisChanged = item.basisVersion !== item.currentBasisVersion;
    const due = item.state === 'delegated' && item.reviewOn && item.reviewOn <= today;
    if (!basisChanged && !due) continue;
    const source = sources.get(item.sourceKey);
    const reason = source?.outcome ?? (item.currentBasisVersion === 'withdrawn' ? '原账本依据已撤回' : '账本依据已变化');
    candidates.push({ sourceKey: item.sourceKey, id: 'follow-' + item.sourceKey, category: 'follow_up',
      priority: 'P0', title: item.title, rationale: [due ? `约定 ${item.reviewOn} 回看` : '', basisChanged ? reason : '', item.owner].filter(Boolean).join(' · '),
      actionHint: '确认结果，或约定下次回看', basisVersion: item.currentBasisVersion, confidentiality: item.confidentiality,
      evidenceDay: source?.evidenceDay ?? null, sortDay: item.reviewOn ?? today, dependsOnIds: source?.dependsOnIds ?? [],
      dependencies: source?.dependencies ?? [], eligible: true, outcome: null });
  }
  candidates.sort((a, b) => Number(b.category === 'follow_up') - Number(a.category === 'follow_up')
    || a.priority.localeCompare(b.priority)
    || (b.actionability ?? 2) - (a.actionability ?? 2)
    || b.sortDay.localeCompare(a.sortDay)
    || a.id.localeCompare(b.id));
  const dailyFocus: DailyFocusItem[] = candidates.slice(0, 5).map((signal, idx) => {
    const { sortDay, eligible, outcome, actionability: _act, ...item } = signal;
    const basisChanged = item.dependsOnIds.some(id => changed.has(id)) ||
      (item.category === 'follow_up' && agenda.some(a => a.sourceKey === item.sourceKey && a.basisVersion !== a.currentBasisVersion));
    return { ...item, rank: idx + 1, basisChanged, basisNotice: basisChanged ? BASIS_CHANGED_NOTICE : null };
  });

  const weeklyCommitments = input.commitments.filter(c => inWeek(planningDay(c.evidence_at)) || inWeek(planningDay(c.due_at)));
  const score = { total: weeklyCommitments.length, done: 0, onTrack: 0, atRisk: 0, slipped: 0, cancelled: 0 };
  const states = { done: 'done', on_track: 'onTrack', at_risk: 'atRisk', slipped: 'slipped', cancelled: 'cancelled' } as const;
  for (const c of weeklyCommitments) {
    const key = states[c.state as keyof typeof states];
    if (key) score[key]++;
  }
  const decisionChanges = input.decisions.filter(d => inWeek(planningDay(d.evidence_at)) && (d.is_current === false || d.needs_review))
    .map(d => ({ id: d.id, title: d.title, status: (d.is_current === false ? 'superseded' : 'needs_review') as 'superseded' | 'needs_review',
      reason: d.review_reason ?? null, meetingId: d.evidence_meeting_id ?? d.meeting_id ?? null, confidentiality: normalizeConfidentiality(d.confidentiality) }));
  const falsifiedAssumptions = input.assumptions.filter(a => a.state === 'falsified' && inWeek(planningDay(a.evidence_at)))
    .map(a => ({ id: a.id, text: a.text, affectedDecisionCount: a.affected_decisions?.length ?? 0,
      meetingId: a.evidence_meeting_id ?? a.meeting_id ?? null, confidentiality: normalizeConfidentiality(a.confidentiality) }));
  const nextWeek = (day: string) => day >= period.nextStart && day <= period.nextEnd;
  const nextDue = input.commitments.filter(c => !['done', 'cancelled'].includes(c.state) && nextWeek(planningDay(c.due_at)));
  const nextWeekFocus = [
    ...nextDue.map(c => `${planningDay(c.due_at)} 到期 · ${c.text}`),
    ...agenda.filter(a => a.state === 'delegated' && nextWeek(a.reviewOn ?? '')).map(a => `${a.reviewOn} 回看 · ${a.title}`),
  ].sort();

  const commitmentRefs = [...weeklyCommitments, ...nextDue].flatMap(c => c.planning_members ?? [c]);
  const egressItems = [...commitmentRefs, ...decisionChanges, ...falsifiedAssumptions]
    .map(row => ({ id: row.id, confidentiality: normalizeConfidentiality(row.confidentiality) }));
  egressItems.push(...agenda.map(a => ({ id: a.sourceKey, confidentiality: a.confidentiality })));
  const dependsOnIds = [...new Set([...dailyFocus.flatMap(f => f.dependsOnIds), ...commitmentRefs.map(c => c.id),
    ...decisionChanges.map(d => d.id), ...falsifiedAssumptions.map(a => a.id),
    ...agenda.flatMap(a => sources.get(a.sourceKey)?.dependsOnIds ?? [])])].sort();
  const basisChangedIds = dependsOnIds.filter(id => changed.has(id));
  const highestConfidentiality = maxConfidentiality([...dailyFocus.map(f => f.confidentiality), ...egressItems.map(e => e.confidentiality)]);
  const headline = `本周涉及 ${score.total} 项承诺，其中 ${score.done} 项已兑现。${decisionChanges.length} 项决议待复核或已变更，${falsifiedAssumptions.length} 个前提已证伪。`;
  const lines = [`# 每周复盘草稿（${weekStart} ~ ${weekEnd}）`, '', headline,
    '', '## 本周安排与跟进', ...(agenda.length ? agenda.map(a => {
      const state = a.state === 'delegated' ? `等待 ${a.owner} · ${a.reviewOn} 回看` : a.state === 'done' ? '已办结' : '本周推进';
      return `- ${a.title}（${state}）${a.nextStep ? ` · ${a.nextStep}` : ''}`;
    }) : ['- 尚未纳入本周安排']),
    '', '## 今日焦点', ...(dailyFocus.length ? dailyFocus.map(f => `- ${f.title} · ${f.rationale}`) : ['- 暂无待处理焦点']),
    '', '## 下周到期与回看', ...(nextWeekFocus.length ? nextWeekFocus.map(x => '- ' + x) : ['- 暂无已约定事项'])];
  if (falsifiedAssumptions.length) lines.push('', '## 证伪假设', ...falsifiedAssumptions.map(a => '- ' + a.text));
  if (decisionChanges.length) lines.push('', '## 决策变更与待复核', ...decisionChanges.map(d => '- ' + d.title));
  if (attentionSummary.length) lines.push('', '## 本周注意力分布', ...attentionSummary.map(a => `- ${a.projectName} · ${a.hours} 小时（${a.sharePct}%）`));
  const weeklyReview = { weekStart, weekEnd, headline, commitmentScorecard: score, decisionChanges, falsifiedAssumptions,
    attentionSummary, nextWeekFocus, markdown: lines.join('\n'), egressItems, dependsOnIds, confidentiality: highestConfidentiality,
    basisChanged: basisChangedIds.length > 0, basisNotice: basisChangedIds.length ? BASIS_CHANGED_NOTICE : null };
  const memberHash = computeMemberHash({ nodes: [
    { id: 'day', version: today }, ...signals.map(s => ({ id: s.sourceKey, version: s.basisVersion, status: s.confidentiality })),
    ...Object.entries(input.priorCompletions ?? {}).map(([key, basis]) => ({ id: 'closed:' + key, version: basis })),
    ...agenda.map(a => ({ id: 'plan:' + a.sourceKey, version: fingerprint([a.state, a.weekStart, a.owner, a.reviewOn, a.title, a.nextStep, a.basisVersion, a.confidentiality]) })),
    ...attentionSummary.map(a => ({ id: 'hours:' + (a.projectId ?? a.projectName), version: a.hours })),
  ] });
  return { axis: 'planning-daily-weekly', generatedAt: input.nowIso, memberHash, agenda, dailyFocus, weeklyReview,
    dependsOnIds, basisChanged: weeklyReview.basisChanged || dailyFocus.some(f => f.basisChanged), basisChangedIds,
    highestConfidentiality, meta: buildViewMeta([...input.commitments, ...input.decisions, ...input.assumptions]) };
}

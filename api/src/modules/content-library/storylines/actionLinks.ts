import type { LineFact } from './issues.js';

type Action = { id: string; basis: 'implements' | 'turn' | 'agenda' };

// 未归线的承诺仍可跟进。只读建议不写关系，也不计入跨会归属。
export function actionLinks(facts: LineFact[], visible: LineFact[]) {
  // 已归线决策也参与消歧，避免过滤后看起来只有一个候选。
  const available = new Set(facts.filter((f) => f.kind === 'decision').map((f) => f.id));
  const decisions = new Set<string>();
  const meetings = new Map<string, LineFact[]>();
  for (const f of visible) {
    if (f.kind !== 'decision' || ['superseded', 'withdrawn', 'retracted', 'cancelled'].includes(f.state ?? ''))
      continue;
    if (available.has(f.id)) decisions.add(f.id);
    if (!f.meetingId) continue;
    if (!meetings.has(f.meetingId)) meetings.set(f.meetingId, []);
    meetings.get(f.meetingId)!.push(f);
  }
  const grouped = new Map<string, Action[]>();
  for (const f of facts) {
    if (
      f.kind !== 'commitment' ||
      ['cancelled', 'done', 'completed', 'fulfilled', 'withdrawn', 'retracted'].includes(f.state ?? '')
    )
      continue;
    let target = f.implements;
    let basis: Action['basis'] = 'implements';
    if (!target) {
      if (f.blockedLink || !f.meetingId) continue;
      const matches = new Map<string, Action['basis']>();
      for (const d of meetings.get(f.meetingId) ?? []) {
        if (d.project && f.project && d.project !== f.project) continue;
        if (f.agendaId && d.agendaId && f.agendaId !== d.agendaId) continue;
        if (f.agendaId && d.agendaId === f.agendaId) matches.set(d.id, 'agenda');
        if (f.anchors?.some((t) => Number.isInteger(t) && t > 0 && d.anchors?.includes(t)))
          matches.set(d.id, 'turn');
      }
      if (matches.size !== 1) continue;
      [[target, basis]] = [...matches];
    }
    if (!decisions.has(target)) continue;
    if (!grouped.has(target)) grouped.set(target, []);
    grouped.get(target)!.push({ id: f.id, basis });
  }
  return [...grouped].map(([decisionId, actions]) => ({ decisionId, actions }));
}

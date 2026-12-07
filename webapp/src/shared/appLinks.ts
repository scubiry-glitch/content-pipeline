// webapp/src/shared/appLinks.ts
// App 1 / App 2 / App 3 跨模块统一深链构造器（ADR-006 P2.1）

export function meetingDetailLink(meetingId: string, view: 'a' | 'b' | 'c' = 'a', dim?: string): string {
  const base = `/meeting/${encodeURIComponent(meetingId)}/${view}`;
  return dim ? `${base}?dim=${encodeURIComponent(dim)}` : base;
}

export function meetingTopicsLink(meetingId: string): string {
  return `/meeting/${encodeURIComponent(meetingId)}/a?dim=topics`;
}

export function meetingTranscriptTurnLink(meetingId: string, turn?: number | string | null): string {
  const base = `/meeting/${encodeURIComponent(meetingId)}/b`;
  return turn !== undefined && turn !== null ? `${base}?turn=${encodeURIComponent(String(turn))}` : base;
}

export function scopeTopicsLink(scopeId?: string | null): string {
  return scopeId
    ? `/meeting/scopes?tab=topics&scopeId=${encodeURIComponent(scopeId)}`
    : '/meeting/scopes?tab=topics';
}

export function axisPeopleLink(tab?: string, scopeId?: string | null): string {
  const q = new URLSearchParams();
  if (tab) q.set('tab', tab);
  if (scopeId) q.set('scopeId', scopeId);
  const qs = q.toString();
  return `/meeting/axes/people${qs ? `?${qs}` : ''}`;
}

export function axisProjectsLink(tab?: string, scopeId?: string | null): string {
  const q = new URLSearchParams();
  if (tab) q.set('tab', tab);
  if (scopeId) q.set('scopeId', scopeId);
  const qs = q.toString();
  return `/meeting/axes/projects${qs ? `?${qs}` : ''}`;
}

export function axisKnowledgeLink(tab?: string, scopeId?: string | null): string {
  const q = new URLSearchParams();
  if (tab) q.set('tab', tab);
  if (scopeId) q.set('scopeId', scopeId);
  const qs = q.toString();
  return `/meeting/axes/knowledge${qs ? `?${qs}` : ''}`;
}

export function personDossierLink(personId: string, opts?: { scopeId?: string | null; meetingId?: string | null }): string {
  const q = new URLSearchParams();
  if (opts?.scopeId) q.set('scopeId', opts.scopeId);
  if (opts?.meetingId) q.set('meetingId', opts.meetingId);
  const qs = q.toString();
  return `/meeting/people/${encodeURIComponent(personId)}${qs ? `?${qs}` : ''}`;
}

export function relationReviewLink(meetingId?: string | null): string {
  return meetingId
    ? `/meeting/review/relations?meetingId=${encodeURIComponent(meetingId)}`
    : '/meeting/review/relations';
}

export function unresolvedReviewLink(): string {
  return '/meeting/review/unresolved';
}

export function ceoPlanningLink(): string {
  return '/ceo/internal/ceo/planning';
}

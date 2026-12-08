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

/** App 2 能力 × 项目矩阵（ADR-006 P4.5）。projectScopeId 来自 App 1 的 project scope，用于定位列。 */
export function knowledgeMatrixLink(opts?: { projectScopeId?: string | null; projectKey?: string | null; capabilityId?: string | null }): string {
  const q = new URLSearchParams();
  const key = opts?.projectKey ?? (opts?.projectScopeId ? `scope:${opts.projectScopeId}` : null);
  if (key) q.set('project', key);
  if (opts?.capabilityId) q.set('capability', opts.capabilityId);
  const qs = q.toString();
  return `/knowledge/matrix${qs ? `?${qs}` : ''}`;
}

/** App 1 项目轴（按 scope 定位），App 2 → App 1 回跳用。 */
export function projectAxisLink(scopeId: string): string {
  return axisProjectsLink(undefined, scopeId);
}

export function ceoPlanningLink(): string {
  return '/ceo/internal/ceo/planning';
}

export function nodeLink(id: string, kind: 'document' | 'discussion' | 'meeting_question', scopeId?: string) {
  const q = new URLSearchParams({ kind });
  if (scopeId) q.set('scopeId', scopeId);
  return '/knowledge/nodes/' + encodeURIComponent(id) + '?' + q;
}

export function storyLink(key: string, ctx: { scopeId?: string; source?: string }, listQuery = '') {
  const q = new URLSearchParams(listQuery);
  q.delete('tab');
  if (ctx.scopeId) q.set('scopeId', ctx.scopeId);
  if (ctx.source) q.set('source', ctx.source);
  return '/knowledge/storylines/' + encodeURIComponent(key) + (q.size ? '?' + q : '');
}

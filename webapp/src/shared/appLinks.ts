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
  // P6.17：逐字原文在「核 · 原文」
  const base = `/meeting/${encodeURIComponent(meetingId)}/c?tab=transcript`;
  return turn !== undefined && turn !== null ? `${base}&turn=${encodeURIComponent(String(turn))}` : base;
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

/** App 2 图谱树与生长诊断（ADR-006 A3.3）。 */
export function knowledgeGraphLink(diag?: string): string {
  return diag ? `/kb/graph?diag=${encodeURIComponent(diag)}` : '/kb/graph';
}

/** App 2 透视矩阵（ADR-006 A3.2）。可传入行列维度或 preset=capability-matrix。 */
export function knowledgePivotLink(opts?: { row?: string; col?: string; preset?: string; source?: string }): string {
  const q = new URLSearchParams();
  if (opts?.preset) q.set('preset', opts.preset);
  if (opts?.row) q.set('row', opts.row);
  if (opts?.col) q.set('col', opts.col);
  if (opts?.source) q.set('source', opts.source);
  const qs = q.toString();
  return `/kb/pivot${qs ? `?${qs}` : ''}`;
}

/** App 2 能力 × 项目矩阵（ADR-006 P4.5，已收敛为透视矩阵预设）。projectScopeId 来自 App 1 的 project scope，用于定位列。 */
export function knowledgeMatrixLink(opts?: { projectScopeId?: string | null; projectKey?: string | null; capabilityId?: string | null }): string {
  const q = new URLSearchParams();
  const key = opts?.projectKey ?? (opts?.projectScopeId ? `scope:${opts.projectScopeId}` : null);
  if (key) q.set('project', key);
  if (opts?.capabilityId) q.set('capability', opts.capabilityId);
  const qs = q.toString();
  return `/kb/matrix${qs ? `?${qs}` : ''}`;
}

/** App 1 项目轴（按 scope 定位），App 2 → App 1 回跳用。 */
export function projectAxisLink(scopeId: string): string {
  return axisProjectsLink(undefined, scopeId);
}

export function ceoTowerLink(): string {
  return '/ceo/internal/ceo/tower';
}

export function ceoPlanningLink(): string {
  return '/ceo/internal/ceo/planning';
}

export function nodeLink(id: string, kind: 'document' | 'discussion' | 'meeting_question' | 'meeting_signal', scopeId?: string) {
  const q = new URLSearchParams({ kind });
  if (scopeId) q.set('scopeId', scopeId);
  return '/kb/nodes/' + encodeURIComponent(id) + '?' + q;
}

export function storyLink(key: string, ctx: { scopeId?: string; source?: string }, listQuery = '') {
  const q = new URLSearchParams(listQuery);
  q.delete('tab');
  if (ctx.scopeId) q.set('scopeId', ctx.scopeId);
  if (ctx.source) q.set('source', ctx.source);
  return '/kb/storylines/' + encodeURIComponent(key) + (q.size ? '?' + q : '');
}

import { createHash } from 'node:crypto';
import type { Reason, SuggestKind as Kind } from './suggestScorer.js';

export const kinds = ['project', 'client'] as const;
export const filters = [
  'all',
  'needs_review',
  'analysis_attention',
  'missing_project',
  'missing_client',
  'pending',
  'no_project_candidate',
  'conflict',
  'deferred',
  'complete',
] as const;
export type Action = 'accept' | 'reject' | 'replace' | 'assign' | 'defer' | 'resume';
export type Binding = {
  scopeId: string;
  name: string;
  kind: Kind;
  origin: 'manual' | 'automatic' | 'unknown';
  locked: boolean;
};
export type Snapshot = {
  meetingId: string;
  title: string;
  meetingDate: string | null;
  revision: string;
  analysis: { state: string; runId: string | null; stale: boolean };
  bindings: Binding[];
  choices: {
    id: string;
    scopeId: string;
    name: string;
    kind: Kind;
    rank: number;
    score: number;
    reasons: Reason[];
    sourceRevision?: string[];
    state: string;
  }[];
  events: { scopeId: string; event: string; id: string }[];
  decisions: { id: string; kind: Kind; action: Action; fingerprint: string }[];
};
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function fingerprint(row: Snapshot, kind: Kind) {
  return digest([
    row.title,
    row.revision,
    row.bindings.filter((b) => b.kind === kind).map((b) => b.scopeId),
    row.choices
      .filter((c) => c.kind === kind && c.state === 'pending')
      .map((c) => [c.scopeId, c.sourceRevision, c.reasons.map((r) => [r.signal, r.sources]).sort()])
      .sort(),
  ]);
}
export function excluded(row: Snapshot, scopeId: string) {
  return (
    row.events.some((e) => e.scopeId === scopeId && e.event === 'excluded') ||
    row.choices.some((c) => c.scopeId === scopeId && c.state === 'rejected')
  );
}

export function reviewOf(row: Snapshot) {
  const { meetingId, title, meetingDate, analysis, bindings } = row;
  const deferredKinds = kinds.filter((kind) =>
    row.decisions.some((d) => d.kind === kind && d.action === 'defer' && d.fingerprint === fingerprint(row, kind)),
  );
  const evidence = new Map<
    string,
    {
      id: string;
      type: 'prior_meeting' | 'turn';
      meetingId: string;
      sourceId: string;
      anchors: number[];
      occurredAt: null;
      excerpt: null;
      stance: 'context';
    }
  >();
  const suggestions = row.choices
    .filter((c) => c.state === 'pending')
    .map(({ state, sourceRevision, ...c }) => {
      const ids = new Set<string>();
      const reasons = c.reasons
        .filter((r) => r.signal === 'mention' || r.sources?.length)
        .map(({ signal, weight, sources }) => {
          for (const source of signal === 'mention' ? [meetingId] : (sources ?? [])) {
            const id = digest([source, signal]);
            ids.add(id);
            evidence.set(id, {
              id,
              type: source === meetingId ? 'turn' : 'prior_meeting',
              meetingId: source,
              sourceId: source,
              anchors: [],
              occurredAt: null,
              excerpt: null,
              stance: 'context',
            });
          }
          return {
            signal,
            weight,
            text: { mention: '标题或正文提及', people: '共同参会人', storyline: '同一故事线' }[signal],
          };
        });
      return { ...c, reasons, evidenceIds: [...ids] };
    });
  const projects = bindings.filter((b) => b.kind === 'project');
  const conflicts = suggestions
    .filter((c) => excluded(row, c.scopeId))
    .map((c) => ({ code: 'EXCLUDED', suggestionIds: [c.id], evidenceIds: c.evidenceIds }));
  if (projects.length > 1) conflicts.push({ code: 'MULTIPLE_PROJECTS', suggestionIds: [], evidenceIds: [] });
  const allowedActions: { action: Action; kind: Kind; suggestionId?: string }[] = [];
  for (const kind of kinds) {
    if (deferredKinds.includes(kind)) {
      allowedActions.push({ kind, action: 'resume' });
      continue;
    }
    const choices = suggestions.filter((c) => c.kind === kind);
    if (choices.length || !bindings.some((b) => b.kind === kind)) allowedActions.push({ kind, action: 'defer' });
    const blocked = kind === 'project' && (projects.length > 1 || projects.some((b) => b.locked));
    if (!blocked) allowedActions.push({ kind, action: 'assign' });
    for (const c of choices) {
      allowedActions.push({ kind, action: 'reject', suggestionId: c.id });
      if (!blocked && !excluded(row, c.scopeId)) {
        allowedActions.push(
          { kind, action: 'accept', suggestionId: c.id },
          { kind, action: 'replace', suggestionId: c.id },
        );
      }
    }
  }
  return {
    meeting: { meetingId, title, meetingDate },
    analysis,
    reviewVersion: digest(row),
    bindings,
    suggestions,
    evidence: [...evidence.values()],
    conflicts,
    deferredKinds,
    allowedActions,
  };
}

export function inbox(rows: Snapshot[], q: { filter: (typeof filters)[number]; limit: number; offset: number }) {
  const counts = Object.fromEntries(filters.map((f) => [f, 0])) as Record<(typeof filters)[number], number>;
  const items = rows
    .map((row) => {
      const { meeting, analysis, bindings, suggestions, deferredKinds, conflicts } = reviewOf(row);
      const summary = (b: Binding) => ({ id: b.scopeId, name: b.name });
      const projects = bindings.filter((b) => b.kind === 'project').map(summary);
      const clients = bindings.filter((b) => b.kind === 'client').map(summary);
      const pending = { project: 0, client: 0 };
      for (const s of suggestions) pending[s.kind]++;
      const attention = ['missing', 'failed', 'cancelled'].includes(analysis.state);
      const states = {
        all: true,
        analysis_attention: attention,
        missing_project: !projects.length,
        missing_client: !clients.length,
        pending: !!suggestions.length,
        no_project_candidate: !projects.length && !pending.project,
        conflict: !!conflicts.length,
        deferred: !!deferredKinds.length,
        complete:
          analysis.state === 'succeeded' &&
          projects.length === 1 &&
          !!clients.length &&
          !suggestions.length &&
          !conflicts.length,
        needs_review:
          attention ||
          !!conflicts.length ||
          kinds.some((k) => !deferredKinds.includes(k) && (pending[k] || !bindings.some((b) => b.kind === k))),
      };
      const flags = filters.filter((f) => states[f]);
      for (const f of flags) counts[f]++;
      return {
        ...meeting,
        analysis,
        project: projects.length === 1 ? projects[0] : null,
        clients,
        pending,
        recommended: kinds.flatMap(kind => {
          const best = suggestions.find(c => c.kind === kind && !excluded(row,c.scopeId));
          return best && !deferredKinds.includes(kind) ? [{kind,name:best.name}] : [];
        }),
        flags,
        deferredKinds,
      };
    })
    .filter((i) => i.flags.includes(q.filter));
  return {
    counts,
    total: items.length,
    limit: q.limit,
    offset: q.offset,
    items: items.slice(q.offset, q.offset + q.limit),
  };
}

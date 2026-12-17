import {
  buildSuggestContext,
  scoreMeeting,
  pickSuggestions,
  type SuggestInputs,
  type MeetingText,
  type SuggestKind,
} from './suggestScorer.js';
import { loadSuggestInputs, loadMeetingTexts, MIN_SUGGEST_SCORE, type SuggestDb } from './suggestRepository.js';
import { knowledgeLines } from './suggestTriggers.js';
import { decisionFact } from './followFacts.js';
import { snapshots } from './reviewRead.js';
import { reviewOf } from './review.js';

type Source = { meetingId: string; scopeId: string };
// Hold all other facts constant. A preview never restores an obsolete project or mutates pending rows.
export function compareCandidates(
  input: SuggestInputs,
  docs: MeetingText[],
  source: Source,
  kind: SuggestKind,
  blocked: Map<string, Set<string>>,
) {
  const clean = input.bindings.filter((b) => b.meetingId !== source.meetingId || b.scopeId !== source.scopeId);
  if (clean.length === input.bindings.length) return [];
  const now = buildSuggestContext(input),
    without = buildSuggestContext({ ...input, bindings: clean });
  return docs
    .filter((m) => m.id !== source.meetingId)
    .flatMap((m) => {
      const bound = [...(now.bindings.get(m.id) ?? [])].filter((id) => now.scopeById.get(id)?.kind === kind);
      const deny = blocked.get(m.id) ?? new Set<string>();
      const rank = (ctx: typeof now) =>
        pickSuggestions(scoreMeeting(ctx, m), kind, { minScore: MIN_SUGGEST_SCORE, exclude: deny }).map(
          ({ scopeId, rank, score }) => ({ scopeId, rank, score, name: now.scopeById.get(scopeId)!.name }),
        );
      const current = rank(now),
        prior = rank(without);
      if (JSON.stringify(current) === JSON.stringify(prior)) return [];
      return [
        { meetingId: m.id, title: m.title, skipped: bound.length ? 'bound' : null, current, without: prior },
      ];
    });
}
export async function preview(db: SuggestDb, ws: string, id: string) {
  const decision = await decisionFact(db, ws, id);
  if (!decision.effective) return { state: 'not_computed', reason: 'superseded', computedAt: null, items: [] };
  const policy =
    (await db.query("SELECT settings->'storylineAutomation' AS policy FROM workspaces WHERE id=$1", [ws])).rows[0]
      ?.policy ?? {};
  const rows = await snapshots(db, ws);
  const pilot = Object.hasOwn(policy, 'pilotScopeId');
  const allowed = new Map(
    rows
      .filter(
        (r) =>
          !pilot ||
          r.bindings.some(
            (b) =>
              b.kind === 'project' &&
              b.scopeId === (typeof policy.pilotScopeId === 'string' ? policy.pilotScopeId.toLowerCase() : null),
          ),
      )
      .map((r) => [r.meetingId, r]),
  );
  if (!allowed.has(decision.meeting_id) || policy.paused === true || policy.suggestions === false)
    return { state: 'not_computed', reason: 'policy', computedAt: null, items: [] };
  const blocked = new Map(
    [...allowed].map(([key, row]) => [
      key,
      new Set([
        ...row.choices.filter((c) => c.state !== 'pending').map((c) => c.scopeId),
        ...row.events.filter((e) => e.event === 'excluded').map((e) => e.scopeId),
      ]),
    ]),
  );
  const inputs = await loadSuggestInputs(db, ws, knowledgeLines);
  const docs = await loadMeetingTexts(db, ws, [...allowed.keys()]);
  const items = compareCandidates(
    inputs,
    docs,
    { meetingId: decision.meeting_id, scopeId: decision.scope_id },
    decision.kind,
    blocked,
  ).map((item) => {
    const row = allowed.get(item.meetingId)!;
    const review = reviewOf(row);
    return {
      ...item,
      conflicts: review.conflicts.map((c) => c.code),
      skipped: row.bindings.some((b) => b.kind === decision.kind && (b.locked || b.origin === 'manual'))
        ? 'locked'
        : (item.skipped ?? (review.deferredKinds.includes(decision.kind) ? 'deferred' : null)),
    };
  });
  return { state: items.length ? 'computed' : 'empty', computedAt: new Date().toISOString(), items };
}

import { createHash } from 'node:crypto';
import type { PersistResult, ResolvedSkeleton } from './stage15.js';

type Identity = { workspace: string; meeting: string; runId?: string };
type Fields = {
  key: string;
  statement?: string;
  quote?: string;
  turns: number[];
  actor?: string | null;
  rawName?: string | null;
};
export type ActionRun = Identity & { at: string; actionVersions?: unknown };

// Assignment evidence has a different lifetime from derived progress and dates.
// The digest authenticates no data on its own: always re-read a live, visible
// staged node and verify the transcript using the caller's original checks.
function digest(ctx: Identity, a: Fields) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'action:v1',
        ctx.workspace,
        ctx.meeting,
        ctx.runId,
        a.key,
        a.statement?.trim(),
        a.quote?.trim(),
        a.turns,
        a.actor ?? null,
        a.rawName ?? null,
      ]),
    )
    .digest('hex');
}
export function snapshotActions(
  ctx: Identity,
  sk: Pick<ResolvedSkeleton, 'decisions' | 'commitments'> & Partial<Pick<ResolvedSkeleton, 'openQuestions'>>,
  ids: PersistResult['ids'],
) {
  if (!ctx.workspace || !ctx.meeting || !ctx.runId) return [];
  const versions = new Set<string>();
  // A subsequent resolution updates the question row even when the
  // original wording, owner and quotation remain unchanged.
  const groups = [
    ['mn.decision', sk.decisions],
    ['mn.commitment', sk.commitments],
    ['mn.question', sk.openQuestions ?? []],
  ] as const;
  for (const [type, nodes] of groups)
    for (const node of nodes) {
      const id = ids[node.localId];
      const decision = 'title' in node;
      if (
        !id?.id ||
        id.type !== type ||
        node.origin ||
        node.summaryConflict ||
        !node.quote?.trim() ||
        !node.anchorTurns.length
      )
        continue;
      const person = decision ? node.proposer : node.owner;
      const statement = decision ? node.title.slice(0, 500) : node.text;
      if (!statement?.trim()) continue;
      versions.add(
        digest(ctx, {
          key: id.type + ':' + id.id,
          statement,
          quote: node.quote,
          turns: node.anchorTurns,
          actor: person?.personId,
          rawName: person?.name || null,
        }),
      );
    }
  return [...versions].sort();
}

export function matchesAction(
  run: ActionRun,
  a: Fields & { workspace: string; meeting: string; created?: string },
) {
  return !!(
    run.workspace &&
    run.meeting &&
    run.runId &&
    run.at &&
    run.workspace === a.workspace &&
    run.meeting === a.meeting &&
    a.created &&
    a.created <= run.at &&
    a.key &&
    a.statement?.trim() &&
    a.quote?.trim() &&
    a.turns?.length &&
    Array.isArray(run.actionVersions) &&
    run.actionVersions.includes(digest(run, a))
  );
}

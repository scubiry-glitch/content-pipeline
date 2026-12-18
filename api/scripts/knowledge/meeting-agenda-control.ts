import { compareWork } from './meeting-assignment-control.js';
import type { GapEvidence } from './meeting-project-gaps.js';
import type { freezeStack } from './meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
type Row = {
  meeting: string;
  example?: { when: string; at: string; runId: string };
  projects: { id: string }[];
};
type Winner = { source: string; score: number; tie: boolean };
const counts = () => ({ tie: 0, unavailable: 0, veto: 0, hit: 0, different: 0, unknown: 0 });
function rank(best: Winner | undefined, source: string, score: number) {
  if (!best || score > best.score) return { source, score, tie: false };
  if (score === best.score && best.source !== source) best.tie = true;
  return best;
}

// Only the first independent upload is passed here. Membership is rebuilt
// per captured run. An action in two agendas cannot be used as a negative.
export function agendaControl(workspace: string, rows: Row[], first: boolean, evidence: GapEvidence) {
  const grounded = evidence.teams?.grounded?.[first ? 'first' : 'back'];
  const pool = rows.flatMap(({ meeting, example: d, projects }) => {
    const actions = grounded?.get(meeting);
    if (!d || !actions?.length) return [];
    const links = new Map<string, number | null>();
    for (const [i, g] of (evidence.agendas ?? []).entries()) {
      if (
        g.workspace !== workspace ||
        g.meeting !== meeting ||
        g.runId !== d.runId ||
        !g.at ||
        g.at < d.when ||
        g.at > d.at
      )
        continue;
      for (const key of g.members ?? []) links.set(key, links.has(key) ? null : i);
    }
    const points = actions.filter((p) => p.at === d.at).map((p) => ({ ...p, group: links.get(p.key) }));
    const decisions = points.filter((p) => p.key.startsWith('mn.decision:'));
    const promises = points.filter((p) => p.key.startsWith('mn.commitment:'));
    const pairs = decisions.flatMap((a) =>
      promises.flatMap((b) => {
        if (a.turn === b.turn || a.quote.includes(b.quote) || b.quote.includes(a.quote)) return [];
        const relation =
          a.group == null || b.group == null ? 'missing' : a.group === b.group ? 'same' : 'split';
        return [{ a, b, relation }];
      }),
    );
    return [{ meeting, projects, ...d, decisions, pairs }];
  });

  // Compare the same two roles across meetings. Require both to match,
  // limiting the score to the weaker arm. References are still unavailable.
  const trials = pool.map((q) => {
    const winners: Partial<Record<'decision' | 'any' | 'same' | 'split', Winner>> = {};
    for (const s of pool) {
      if (q.meeting === s.meeting || (first && s.at >= q.when)) continue;
      for (const a of q.decisions)
        for (const b of s.decisions) {
          const decision = compareWork(a, b);
          if (!decision) continue;
          winners.decision = rank(winners.decision, s.meeting, decision);
          for (const t of q.pairs) {
            if (t.a !== a) continue;
            for (const p of s.pairs) {
              if (p.a !== b) continue;
              const score = Math.min(decision, compareWork(t.b, p.b));
              if (!score) continue;
              winners.any = rank(winners.any, s.meeting, score);
              if (t.relation === 'missing' || p.relation === 'missing') continue;
              const arm = t.relation === 'same' && p.relation === 'same' ? 'same' : 'split';
              winners[arm] = rank(winners[arm], s.meeting, score);
            }
          }
        }
    }
    return { q, winners };
  });

  return (covered: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => {
    const out = {
      actions: 0,
      paired: 0,
      linked: 0,
      both: 0,
      decision: counts(),
      any: counts(),
      same: counts(),
      split: counts(),
    };
    for (const { q, winners } of trials) {
      if (covered.has(q.meeting)) continue;
      out.actions++;
      if (q.pairs.length) out.paired++;
      if (q.pairs.some((p) => p.relation === 'same')) out.linked++;
      if (winners.same && winners.split) out.both++;
      const truth = refs.filter((r) => r.kind === 'project' && r.meetingId === q.meeting);
      for (const arm of ['decision', 'any', 'same', 'split'] as const) {
        const best = winners[arm];
        if (!best) continue;
        if (best.tie) {
          out[arm].tie++;
          continue;
        }
        const projects = new Set(
          refs
            .filter(
              (r) =>
                r.kind === 'project' &&
                r.meetingId === best.source &&
                (!first || (r.boundAt && r.boundAt < q.when)),
            )
            .map((r) => r.scopeId),
        );
        const [id] = projects;
        out[arm][
          projects.size !== 1 || !q.projects.some((p) => p.id === id)
            ? 'unavailable'
            : deny.has(best.source + ':' + id) || deny.has(q.meeting + ':' + id)
              ? 'veto'
              : !truth.length
                ? 'unknown'
                : truth.some((r) => r.scopeId === id)
                  ? 'hit'
                  : 'different'
        ]++;
      }
    }
    return out;
  };
}

import {
  evolutionFamilies,
  type EvolutionInput,
  type EvolutionPath,
} from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import type { storyLogic } from '../../src/modules/meeting-notes/scope/storyLogic.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';

// Inspect the outcome of a particular earlier decision or question. Covers
// only the currently visible graph, never the state at the first run.
type Input = Omit<EvolutionInput, 'nodes'> & {
  nodes: (EvolutionInput['nodes'][number] & { turns?: number[] })[];
};
export function followUp<T = undefined>(
  input: Input,
  g: ReturnType<typeof storyLogic>,
  compare?: (paths: EvolutionPath[]) => T,
) {
  const docs = input.docs.filter((d) => d.workspace === input.workspace);
  const families = evolutionFamilies(docs);
  const days = new Map(docs.map((d) => [d.id, d.day]));
  const edges = new Map(input.edges.filter((e) => e.workspace === input.workspace).map((e) => [e.id, e]));
  const before = (a: EvolutionPath, b: EvolutionPath) =>
    families.get(a.meeting) !== families.get(b.meeting) && days.get(a.meeting)! < days.get(b.meeting)!;
  const update = [...g.assumptions, ...g.dependency, ...g.alternatives, ...g.execution];
  const targets = (ps: EvolutionPath[]) => new Set(ps.map((p) => p.end)).size;
  const direct = g.direct.filter((p) => ['based_on', 'reaffirms', 'supersedes'].includes(p.relations[0]));
  const disputed = new Set(g.afterDissent.map((p) => p.ids[0]));
  const later = direct.filter((p) => disputed.has(p.ids[0]));
  const dissent = {
    decisions: targets(later),
    extended: targets(later.filter((p) => p.relations[0] === 'based_on')),
    reaffirmed: targets(later.filter((p) => p.relations[0] === 'reaffirms')),
    replaced: targets(later.filter((p) => p.relations[0] === 'supersedes')),
  };
  const issues = new Map<string, EvolutionPath[]>();
  for (const p of g.direct)
    if (['resolves', 're_raises'].includes(p.relations[0])) {
      const group = issues.get(p.end) ?? [];
      group.push(p);
      issues.set(p.end, group);
    }
  const questions = {
    total: issues.size,
    repeatedBeforeResolution: 0,
    raisedAfterResolution: 0,
    resolved: 0,
  };
  for (const paths of issues.values()) {
    const raises = paths.filter((p) => p.relations[0] === 're_raises');
    const solutions = paths.filter((p) => p.relations[0] === 'resolves');
    if (solutions.length) questions.resolved++;
    if (raises.some((p) => solutions.some((q) => before(p, q)))) questions.repeatedBeforeResolution++;
    if (raises.some((p) => solutions.some((q) => before(q, p)))) questions.raisedAfterResolution++;
  }

  const branches = {
    forks: g.forks.length,
    reconverged: g.reconverged.length,
    delayed: g.delayed.length,
    withFeedback: 0,
  };
  for (const fork of g.forks) {
    const children = g.basis.filter((p) => fork.edges.includes(p.ids[0]));
    if (children.some((p) => update.some((q) => q.end === p.start && before(p, q)))) branches.withFeedback++;
  }

  const bodies = new Map<string, string[]>();
  function anchored(id: string) {
    const edge = edges.get(id);
    if (!edge) return [];
    if (!bodies.has(edge.meeting)) {
      const content = docs.find((d) => d.id === edge.meeting)!.text;
      bodies.set(
        edge.meeting,
        buildStage0({ content }).turns.map((t) => t.text),
      );
    }
    const body = bodies.get(edge.meeting)!;
    return edge.turns.filter((i) => body[i - 1]?.includes(edge.quote) && !/<!--|-->/.test(body[i - 1]));
  }
  // Two independent routes from the same new decision to the same old one,
  // e.g. resolves -> blocks alongside based_on. Shared speech is a lead only.
  const linked = direct.filter((p) => update.some((q) => q.start === p.start && q.end === p.end));
  const shared = linked.filter((p) =>
    update.some(
      (q) =>
        q.start === p.start &&
        q.end === p.end &&
        anchored(q.ids[0]).some((t) => anchored(p.ids[0]).includes(t)),
    ),
  );
  const nearby = (p: EvolutionPath, q: EvolutionPath) =>
    q.start === 'mn.meeting:' + p.meeting && q.end === p.end;
  const signals = direct.filter((p) => update.some((q) => nearby(p, q)));
  const sameTurn = signals.filter((p) =>
    update.some((q) => nearby(p, q) && anchored(q.ids[0]).some((t) => anchored(p.ids[0]).includes(t))),
  );
  const explained = g.replacements.filter((p) => edges.get(p.ids[0])?.reason?.trim());
  const quoted = explained.filter((p) => {
    const e = edges.get(p.ids[0])!;
    return e.quote.includes(e.reason!.trim()) && anchored(e.id).length > 0;
  });
  // Risks point toward decisions. Look up the incoming warning locally
  // without reversing a historical edge or treating it as identity.
  const nodes = new Map(
    input.nodes.filter((n) => n.workspace === input.workspace && days.has(n.meeting)).map((n) => [n.key, n]),
  );
  const warned = new Set<string>();
  for (const e of edges.values()) {
    if (e.layer !== 'L1' || !e.id || !e.quote?.trim() || !Array.isArray(e.turns)) continue;
    const inverse = e.rel === 'inverse_of';
    if (!inverse && e.rel !== 'threatens') continue;
    const [key, target] = inverse && e.to.startsWith('mn.risk:') ? [e.to, e.from] : [e.from, e.to];
    if (
      !key.startsWith('mn.risk:') ||
      !(target.startsWith('mn.assumption:') || (!inverse && target.startsWith('mn.decision:')))
    )
      continue;
    const risk = nodes.get(key);
    if (!risk || risk.meeting !== e.meeting || nodes.get(target)?.meeting !== e.meeting) continue;
    if (anchored(e.id).some((turn) => risk.turns?.includes(turn))) warned.add(target);
  }
  const affected = direct.filter((p) => warned.has(p.end));
  const both = affected.filter((p) => warned.has(p.start));
  const warnings = {
    decisions: targets(affected),
    forks: g.forks.filter((f) => warned.has(f.key)).length,
    bothDecisions: both.length,
    premisesConfirmed: targets(g.direct.filter((p) => warned.has(p.end) && p.relations[0] === 'confirms')),
    premisesFalsified: targets(g.direct.filter((p) => warned.has(p.end) && p.relations[0] === 'falsifies')),
  };
  return {
    warnings,
    byProject: compare
      ? { warned: compare(affected), bothWarned: compare(both), signals: compare(signals) }
      : undefined,
    meetingSignals: { sameMeeting: signals.length, sameTurn: sameTurn.length },
    branches,
    questions,
    dissent,
    feedback: { sameDecision: linked.length, sameTurn: shared.length },
    replacementReasons: { total: g.replacements.length, reported: explained.length, quoted: quoted.length },
  };
}

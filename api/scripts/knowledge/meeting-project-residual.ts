import { compareWork, errorPairs } from './meeting-work-stability.js';
import { residualIndex } from '../../src/modules/meeting-notes/scope/projectResidual.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { freezeStack, type Proposal } from './meeting-stack.js';
import { verifiedEvolution } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { replayLogic, type LogicInput } from '../../src/modules/meeting-notes/scope/logicReplay.js';

// Negative control only. Traverse actual work nodes in either direction, so
// siblings also lose each other's examples. Never join through co-attendance,
// a shared meeting, or a meeting-level report on several unrelated tasks.
export function relationHoldout(input: LogicInput) {
  const { nodes, links } = verifiedEvolution({ ...input, runs: new Map() });
  const adjacent = new Map<string, Set<string>>();
  const reports = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, value: string) => {
    const values = map.get(key) ?? new Set<string>();
    map.set(key, values.add(value));
  };
  function connect({ from, to, meeting }: { from: string; to: string; meeting: string }) {
    if (from.startsWith('mn.meeting:')) {
      add(reports, to, meeting);
      if (!adjacent.has(to)) adjacent.set(to, new Set());
    } else {
      add(adjacent, from, to);
      add(adjacent, to, from);
    }
  }
  for (const group of links.values()) for (const link of group) connect(link);
  replayLogic(input, undefined, (first, claim) => {
    if (!first) connect(claim);
  });
  const blocked = new Map<string, Set<string>>();
  const seen = new Set<string>();
  for (const key of adjacent.keys()) {
    if (seen.has(key)) continue;
    const pending = [key];
    const meetings = new Set<string>();
    while (pending.length) {
      const node = pending.pop()!;
      if (seen.has(node)) continue;
      seen.add(node);
      meetings.add(nodes.get(node)!.meeting);
      for (const id of reports.get(node) ?? []) meetings.add(id);
      for (const peer of adjacent.get(node) ?? []) if (!seen.has(peer)) pending.push(peer);
    }
    for (const a of meetings) for (const b of meetings) if (a !== b) add(blocked, a, b);
  }
  return blocked;
}

export function residualStudy(
  input: LanguageInput,
  base: Record<'first' | 'back', Proposal[]>,
  graph?: Pick<LogicInput, 'nodes' | 'records' | 'edges'>,
) {
  const related = graph
    ? relationHoldout({
        workspace: input.workspace,
        docs: input.docs,
        nodes: graph.nodes,
        records: graph.records,
        edges: graph.edges,
      })
    : undefined;
  const predict = residualIndex(input, compareWork);
  const grade = { ...input, roots: new Set<string>() };
  type Results = ReturnType<typeof predict>;
  function pass(first: boolean, results: Results) {
    const start = { name: 'baseline', rows: base[first ? 'first' : 'back'] };
    const baseline = freezeStack(grade, [start], first);
    const refs = baseline.refs.filter((r) => r.kind === 'project');
    const manual = new Set(refs.filter((r) => r.confirmed).map((r) => r.meetingId));
    const bucket = () => ({
      total: 0,
      name: 0,
      nearest: 0,
      ridge: 0,
      joint: 0,
      weighted: 0,
      stage: 0,
      stable: 0,
      separate: 0,
    });
    const learnableGaps: Results = [];
    const support = { unavailable: bucket(), none: bucket(), few: bucket(), many: bucket() };
    // Grade after freezing. An unavailable directory is different from a
    // project with no usable examples, even if neither can be learned.
    for (const r of results) {
      const ids = new Set(refs.filter((t) => t.meetingId === r.meeting).map((t) => t.scopeId));
      if (ids.size !== 1) continue;
      const [target] = ids;
      const n = r.support.get(target);
      if (n && !baseline.kept.has(r.meeting)) learnableGaps.push(r);
      const b =
        n === undefined ? support.unavailable : !n ? support.none : n <= 2 ? support.few : support.many;
      b.total++;
      for (const field of [
        'name',
        'nearest',
        'ridge',
        'joint',
        'weighted',
        'stage',
        'stable',
        'separate',
      ] as const)
        if (r[field] === target) b[field]++;
    }
    function evaluate(name: Exclude<keyof (typeof results)[number], 'meeting' | 'sources' | 'support'>) {
      const rows = results.flatMap((r) => (r[name] ? [{ meeting: r.meeting, scope: r[name]! }] : []));
      const { score, frozen, admitted } = freezeStack(grade, [start, { name, rows }], first);
      const { gain, covered } = frozen[1];
      return {
        projects: new Set([...gain.values()].flatMap((xs) => xs.map((x) => x.id))).size,
        alone: score(admitted[1]).project,
        gain: score(gain).project,
        manual: score(new Map([...gain].filter(([id]) => manual.has(id)))).project,
        covered,
      };
    }
    return {
      ran: results.length,
      examples: results.reduce((sum, r) => sum + r.sources, 0),
      support,
      baseline: baseline.score(baseline.kept),
      name: evaluate('name'),
      nearest: evaluate('nearest'),
      ridge: evaluate('ridge'),
      joint: evaluate('joint'),
      weighted: evaluate('weighted'),
      stage: evaluate('stage'),
      few: evaluate('few'),
      agreed: evaluate('agreed'),
      stable: evaluate('stable'),
      separate: evaluate('separate'),
      work: {
        decision: evaluate('decision'),
        commitment: evaluate('commitment'),
        agreement: evaluate('agreement'),
        stable: evaluate('batchStable'),
        unnamed: evaluate('unnamed'),
        paired: errorPairs(results, refs),
        learnableGaps: errorPairs(learnableGaps, refs),
        gaps: errorPairs(
          results.filter((r) => !baseline.kept.has(r.meeting)),
          refs,
        ),
      },
    };
  }
  const covered = freezeStack(grade, [{ name: 'baseline', rows: base.back }], false).kept;
  function paired(before: Results, after: Results) {
    const previous = new Map(before.map((r) => [r.meeting, r]));
    const counts = { retained: 0, affected: 0, changed: 0, lost: 0, added: 0 };
    for (const r of after) {
      if (covered.has(r.meeting)) continue;
      const prior = previous.get(r.meeting)!;
      if (!prior.separate) {
        if (r.separate) counts.added++;
        continue;
      }
      if (prior.sources > r.sources) counts.affected++;
      if (!r.separate) counts.lost++;
      else if (prior.separate === r.separate) counts.retained++;
      else counts.changed++;
    }
    return counts;
  }
  const back = predict(false);
  const held = predict(false, true);
  const unlinked = related ? predict(false, true, related) : undefined;
  return {
    total: input.docs.filter((d) => d.workspace === input.workspace).length,
    first: pass(true, predict(true)),
    back: pass(false, back),
    heldFirst: pass(true, predict(true, true)),
    heldBack: pass(false, held),
    ...(related && unlinked
      ? {
          linked: related.size,
          unlinkedBack: pass(false, unlinked),
          paired: { feedback: paired(back, held), relations: paired(held, unlinked) },
        }
      : {}),
  };
}

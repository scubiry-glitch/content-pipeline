import { decisionImpact } from '../../src/modules/meeting-notes/scope/decisionImpact.js';
import { followUp } from './meeting-follow-up.js';
import {
  replayLogic,
  type GroundedDependency,
  type LogicInput,
} from '../../src/modules/meeting-notes/scope/logicReplay.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import {
  evolutionFamilies,
  type EvolutionInput,
  type EvolutionPath,
} from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { storyLogic } from '../../src/modules/meeting-notes/scope/storyLogic.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import { quoteMatches } from '../../src/modules/meeting-notes/runs/staged/stage4.js';
import { readEvolution } from './meeting-evolution.js';

type Tension = EvolutionInput['nodes'][number] & { moments: unknown; conflict?: string; evidence?: string };
export async function readLogic(db: SuggestDb, ws: string, ids: string[]) {
  const { nodes, edges } = await readEvolution(db, ws, ids, true);
  if (!ws || !ids.length) return { nodes, edges, tensions: [] };
  const tensions: Tension[] = (
    await db.query(
      `SELECT t.workspace_id::text AS workspace,a.id AS meeting,
 'mn.tension:'||t.id::text AS key,t.moments,t.meta->>'conflict' AS conflict,t.meta->>'evidence' AS evidence,
 to_char(t.computed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM mn_tensions t JOIN assets a ON a.workspace_id=$1 AND a.id=t.meeting_id::text
 WHERE t.workspace_id=$1 AND a.id=ANY($2::text[]) AND t.source='staged'
 AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' ORDER BY t.id`,
      [ws, ids],
    )
  ).rows;
  const risks = await db.query(
    `SELECT r.workspace_id::text AS workspace,a.id AS meeting,
 'mn.risk:'||r.id::text AS key,r.anchor_turns AS turns,
 to_char(greatest(r.created_at,r.updated_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM mn_risks r JOIN assets a ON a.workspace_id=$1 AND a.id=r.metadata->>'firstRaisedMeetingId'
 WHERE r.workspace_id=$1 AND a.id=ANY($2::text[]) AND r.source='staged'
 AND r.node_status='active' AND r.retracted_at IS NULL AND r.confidentiality IN ('public','internal')
 AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' ORDER BY r.id`,
    [ws, ids],
  );
  return { nodes: [...nodes, ...tensions, ...risks.rows], edges, tensions };
}

// Both quoted positions must be recoverable. Still only evidence of disagreement at the earlier meeting.
function bilateral(row: Tension, body: string[]) {
  if (row.evidence !== 'stated' || !row.conflict?.trim() || !Array.isArray(row.moments)) return false;
  const voiced = row.moments.filter(
    (m) =>
      m &&
      typeof m.who === 'string' &&
      m.who.trim() &&
      Number.isInteger(m.turn) &&
      body[m.turn - 1] &&
      typeof m.quote === 'string' &&
      typeof m.stance === 'string' &&
      quoteMatches(m.quote, [body[m.turn - 1]]) &&
      quoteMatches(m.stance, [m.quote]),
  );
  return voiced.some((a) =>
    voiced.some(
      (b) => a.turn !== b.turn && a.who.trim() !== b.who.trim() && a.stance.trim() !== b.stance.trim(),
    ),
  );
}

type Comparison = {
  bindings: { workspace: string; meetingId: string; personId: string; status: string }[];
  refs: { meetingId: string; scopeId: string; kind: string }[];
  deny: ReadonlySet<string>;
};

// Historical associations are a diagnostic only. Nothing here can create or rank a graph edge.
function compareMeetings(workspace: string, data: Comparison) {
  const persons = new Map<string, Set<string>>();
  for (const b of data.bindings) {
    if (b.workspace !== workspace || b.status !== 'confirmed' || !b.personId) continue;
    const set = persons.get(b.meetingId) ?? new Set<string>();
    persons.set(b.meetingId, set.add(b.personId));
  }
  const projects = (id: string) => [
    ...new Set(data.refs.filter((r) => r.meetingId === id && r.kind === 'project').map((r) => r.scopeId)),
  ];
  return function compare(paths: Pick<EvolutionPath, 'prior' | 'meeting'>[]) {
    const counts = () => ({ total: 0, hit: 0, conflict: 0, unknown: 0, multiple: 0, excluded: 0 });
    const result = { shared: counts(), distinct: counts(), unidentified: counts() };
    const pairs = new Map(paths.map((p) => [JSON.stringify([p.prior, p.meeting]), p]));
    for (const { prior, meeting } of pairs.values()) {
      const before = persons.get(prior),
        after = persons.get(meeting);
      const row =
        !before || !after
          ? result.unidentified
          : [...before].some((id) => after.has(id))
            ? result.shared
            : result.distinct;
      row.total++;
      const from = projects(prior),
        to = projects(meeting);
      if (from.length > 1 || to.length > 1) row.multiple++;
      else if (
        from.some((id) => data.deny.has(prior + ':' + id) || data.deny.has(meeting + ':' + id)) ||
        to.some((id) => data.deny.has(meeting + ':' + id))
      )
        row.excluded++;
      else if (!from.length || !to.length) row.unknown++;
      else if (from[0] === to[0]) row.hit++;
      else row.conflict++;
    }
    return result;
  };
}
function comparePaths(
  compare: ReturnType<typeof compareMeetings>,
  logic: ReturnType<typeof storyLogic>,
  anchoredDissent: EvolutionPath[],
) {
  const junction = (groups: typeof logic.forks) =>
    compare(logic.basis.filter((p) => groups.some((g) => g.edges.includes(p.ids[0]))));
  return {
    basis: compare(logic.basis),
    forks: junction(logic.forks),
    joins: junction(logic.joins),
    afterDissent: compare(logic.afterDissent),
    anchoredDissent: compare(anchoredDissent),
    dependency: compare(logic.dependency),
    assumptions: compare(logic.assumptions),
    execution: compare(logic.execution),
    alternatives: compare(logic.alternatives),
  };
}

export function logicStudy(
  input: Omit<EvolutionInput, 'nodes'> & Pick<LogicInput, 'nodes'>,
  tensions: Tension[],
  evidence?: Comparison,
  records?: LogicInput['records'],
) {
  const logic = storyLogic(input);
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const verified = new Map(
    tensions.filter((t) => t.workspace === input.workspace && docs.has(t.meeting)).map((t) => [t.key, t]),
  );
  const bodies = new Map<string, string[]>();
  function speech(id: string) {
    if (!bodies.has(id))
      bodies.set(
        id,
        buildStage0({ content: docs.get(id)!.text }).turns.map((t) =>
          t.text.replace(/<!--[\s\S]*?-->/g, ' '),
        ),
      );
    return bodies.get(id)!;
  }
  // The newer link and earlier dispute each need speech from their own decision's turns.
  const nodes = new Map(input.nodes.filter((n) => n.workspace === input.workspace).map((n) => [n.key, n]));
  const edges = new Map(input.edges.filter((e) => e.workspace === input.workspace).map((e) => [e.id, e]));
  const anchored = logic.afterDissent.filter((p) =>
    p.ids.every((id) => {
      const edge = edges.get(id);
      if (!edge || !docs.has(edge.meeting)) return false;
      const src = nodes.get(edge.from);
      if (!src?.turns || src.meeting !== edge.meeting) return false;
      const body = speech(edge.meeting);
      const shared = [...new Set(edge.turns)].filter((t) => src.turns!.includes(t)).sort((a, b) => a - b);
      return quoteMatches(
        edge.quote,
        shared.map((t) => body[t - 1] ?? ''),
      );
    }),
  );
  const both = logic.afterDissent.filter((p) => {
    const row = verified.get(p.end);
    return row && row.meeting === p.prior && bilateral(row, speech(row.meeting));
  });
  const count = (paths: EvolutionPath[]) => new Set(paths.map((p) => p.meeting)).size;
  function group(paths: EvolutionPath[]) {
    const kinds: Record<string, number> = {};
    for (const rel of new Set(paths.map((p) => p.relations[0])))
      kinds[rel] = count(paths.filter((p) => p.relations[0] === rel));
    return { paths: paths.length, meetings: count(paths), kinds };
  }
  const compare = evidence ? compareMeetings(input.workspace, evidence) : undefined;
  const dependencies: Record<'first' | 'back', GroundedDependency[]> = { first: [], back: [] };
  const explicit = records
    ? replayLogic({ ...input, records }, compare, (first, d) => {
        if (d.rel === 'branch_of' || d.rel === 'depends_on')
          dependencies[first ? 'first' : 'back'].push({ ...d, rel: d.rel });
      })
    : undefined;
  function impact(first: boolean) {
    const runs = records
      ? new Map(
          records.filter((r) => r.workspace === input.workspace && r.first).map((r) => [r.meeting, r.at]),
        )
      : input.runs;
    const items = decisionImpact({ ...input, runs }, first, dependencies[first ? 'first' : 'back']);
    function summarize(action: (typeof items)[number]['action']) {
      const rows = items.filter((r) => r.action === action);
      return {
        events: new Set(rows.map((r) => r.path[0])).size,
        items: rows.length,
        commitments: rows.filter((r) => r.target.startsWith('mn.commitment:')).length,
        byProject: compare?.(rows),
        newPairs: compare?.(rows.filter((r) => !r.directPair)),
      };
    }
    return {
      review: summarize('review'),
      checkBlocker: summarize('checkBlocker'),
      checkRelease: summarize('checkRelease'),
      context: summarize('context'),
      relatedWork: summarize('relatedWork'),
    };
  }
  return {
    impact: { first: impact(true), back: impact(false) },
    total: docs.size,
    followUp: followUp(input, logic, compare),
    explicit,
    structures: evidence ? compareStructures(input, logic, evidence) : undefined,
    comparison: compare ? comparePaths(compare, logic, anchored) : undefined,
    basis: group(logic.basis),
    replacements: group(logic.replacements),
    forks: logic.forks.length,
    joins: logic.joins.length,
    afterDissent: { ...group(logic.afterDissent), anchored: count(anchored), bilateral: count(both) },
    dependency: group(logic.dependency),
    execution: group(logic.execution),
    assumptions: group(logic.assumptions),
    alternatives: group(logic.alternatives),
  };
}

// Grade whole decision structures, including all independent branches, only after
// freezing the topology. A temporal sequence is not evidence of causal attribution.
function compareStructures(
  input: EvolutionInput,
  logic: ReturnType<typeof storyLogic>,
  evidence: Comparison,
) {
  const docs = input.docs.filter((d) => d.workspace === input.workspace);
  const family = evolutionFamilies(docs);
  const days = new Map(docs.map((d) => [d.id, d.day]));
  const distinct = (a: string, b: string) => family.get(a) !== family.get(b);
  const grouped = (paths: EvolutionPath[]) => {
    const map = new Map<string, EvolutionPath[]>();
    for (const p of paths) {
      const group = map.get(p.end) ?? [];
      group.push(p);
      map.set(p.end, group);
    }
    return map;
  };
  const junction = (groups: typeof logic.forks) =>
    groups.map((g) =>
      logic.basis.filter((p) => g.edges.includes(p.ids[0])).flatMap((p) => [p.prior, p.meeting]),
    );
  // One comparison per original item, never pair two different issues in one meeting.
  function opposite(kinds: string[][]) {
    const out: string[][] = [];
    for (const paths of grouped(logic.direct).values()) {
      for (const [left, right] of kinds) {
        const a = paths.filter((p) => p.relations[0] === left);
        const b = paths.filter((p) => p.relations[0] === right);
        const peers = [
          ...a.filter((p) => b.some((q) => distinct(p.meeting, q.meeting))),
          ...b.filter((p) => a.some((q) => distinct(p.meeting, q.meeting))),
        ];
        if (peers.length) out.push([peers[0].prior, ...peers.map((p) => p.meeting)]);
      }
    }
    return out;
  }
  const later = grouped(
    logic.direct.filter((p) => ['based_on', 'reaffirms', 'supersedes'].includes(p.relations[0])),
  );
  const revisited: string[][] = [],
    replacedAfterChallenge: string[][] = [];
  // The middle meeting must have revisited an assumption, blocking issue,
  // rejected option or commitment tied to the exact same historical decision.
  const middle = grouped([
    ...logic.assumptions,
    ...logic.dependency,
    ...logic.alternatives,
    ...logic.execution,
  ]);
  for (const [key, paths] of middle) {
    const all = new Set<string>(),
      changes = new Set<string>();
    for (const p of paths) {
      for (const q of later.get(key) ?? []) {
        if (!distinct(p.meeting, q.meeting) || days.get(p.meeting)! >= days.get(q.meeting)!) continue;
        all.add(p.prior).add(p.meeting).add(q.meeting);
        if (['falsifies', 'validates', 'cancels'].includes(p.relations[0]) && q.relations[0] === 'supersedes')
          changes.add(p.prior).add(p.meeting).add(q.meeting);
      }
    }
    if (all.size) revisited.push([...all]);
    if (changes.size) replacedAfterChallenge.push([...changes]);
  }
  const groups = {
    forks: junction(logic.forks),
    joins: junction(logic.joins),
    delayed: logic.delayed.map((d) => d.meetings),
    decisionChanges: opposite([['reaffirms', 'supersedes']]),
    opposingResults: opposite([
      ['confirms', 'falsifies'],
      ['validates', 'invalidates'],
      ['completes', 'cancels'],
    ]),
    revisited,
    replacedAfterChallenge,
  };
  const projects = new Map<string, Set<string>>();
  for (const r of evidence.refs) {
    if (r.kind !== 'project' || !r.scopeId || !days.has(r.meetingId)) continue;
    const set = projects.get(r.meetingId) ?? new Set<string>();
    projects.set(r.meetingId, set.add(r.scopeId));
  }
  function score(rows: string[][]) {
    const result = {
      total: rows.length,
      aligned: 0,
      split: 0,
      unknown: 0,
      multiple: 0,
      excluded: 0,
      excludedWithSplit: 0,
    };
    for (const row of rows) {
      const ids = [...new Set(row)];
      const labels = ids.map((id) => projects.get(id) ?? new Set<string>());
      const known = [...new Set(labels.flatMap((s) => [...s]))];
      if (labels.some((s) => s.size > 1)) result.multiple++;
      else if (ids.some((id) => known.some((project) => evidence.deny.has(id + ':' + project)))) {
        result.excluded++;
        if (known.length > 1) result.excludedWithSplit++;
      } else if (known.length > 1) result.split++;
      else if (labels.some((s) => s.size === 0)) result.unknown++;
      else result.aligned++;
    }
    return result;
  }
  return {
    forks: score(groups.forks),
    joins: score(groups.joins),
    delayed: score(groups.delayed),
    decisionChanges: score(groups.decisionChanges),
    opposingResults: score(groups.opposingResults),
    revisited: score(groups.revisited),
    replacedAfterChallenge: score(groups.replacedAfterChallenge),
  };
}

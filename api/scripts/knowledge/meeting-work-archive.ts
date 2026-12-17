import {
  sourceLocator,
  type readActionAnchors,
} from '../../src/modules/meeting-notes/scope/actionSources.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { BusinessNode } from '../../src/modules/meeting-notes/scope/projectFacts.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';

type Doc = {
  workspace: string;
  id: string;
  when: string;
  day: string;
  family?: string;
  text: string;
  nodes: BusinessNode[];
};
type Edge = {
  workspace: string;
  meeting: string;
  source: string;
  target: string;
  rel: string;
  quote: string;
  turns: number[];
};
type Hop = { workspace: string; meeting: string; prior: string };
// Only meeting endpoints are needed. Even links with no quotable proof enter this
// deliberately permissive upper bound. No content or label is selected.
export async function readRelationNetwork(db: SuggestDb, ws: string, ids: string[]): Promise<Hop[]> {
  if (!ws || !ids.length) return [];
  const nodes = [
    ['mn_decisions', 'meeting_id', 'mn.decision'],
    ['mn_commitments', 'meeting_id', 'mn.commitment'],
    ['mn_open_questions', 'first_raised_meeting_id', 'mn.question'],
    ['mn_assumptions', 'meeting_id', 'mn.assumption'],
    ['mn_judgments', 'abstracted_from_meeting_id', 'mn.judgment'],
    ['mn_counterfactuals', 'meeting_id', 'mn.counterfactual'],
  ]
    .map(
      ([table, meeting, kind]) => `SELECT '${kind}' AS kind,id,${meeting}::text AS prior FROM ${table}
 WHERE workspace_id=$1 AND ${meeting}::text=ANY($2::text[]) AND node_status='active' AND retracted_at IS NULL
 ${table === 'mn_counterfactuals' ? '' : "AND confidentiality IN ('internal','public')"}`,
    )
    .join(' UNION ALL ');
  const result = await db.query(
    `WITH n AS (${nodes})
 SELECT DISTINCT r.workspace_id::text AS workspace,r.meeting_id::text AS meeting,n.prior
 FROM mn_relations r JOIN n ON r.dst_type=n.kind AND r.dst_id=n.id
 WHERE r.workspace_id=$1 AND r.meeting_id::text=ANY($2::text[]) AND r.layer='L2' AND r.status='active'`,
    [ws, ids],
  );
  return result.rows;
}

function reach(input: Input, docs: Doc[], refs: Input['refs']) {
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const earlier = new Map(docs.map((d) => [d.id, new Set<string>()]));
  const neighbors = new Map(docs.map((d) => [d.id, new Set<string>()]));
  const ordered = [...docs].sort((a, b) => a.when.localeCompare(b.when));
  const times = new Map(docs.map((d) => [d.id, d.when]));
  for (const { workspace, meeting, prior } of input.network ?? []) {
    if (
      workspace !== input.workspace ||
      !times.has(meeting) ||
      !times.has(prior) ||
      families.get(meeting) === families.get(prior)
    )
      continue;
    if (times.get(prior) && times.get(prior)! < times.get(meeting)!) earlier.get(meeting)!.add(prior);
    neighbors.get(meeting)!.add(prior);
    neighbors.get(prior)!.add(meeting);
  }
  // In the forward DAG even a perfect propagation rule cannot reach an
  // unseeded node with no predecessor. Some downstream misses can share a root.
  const allowed = Math.floor(docs.length / 20),
    seen = new Set<string>();
  let roots = 0;
  for (const d of ordered) {
    const prev = earlier.get(d.id)!;
    if (input.covered.first.has(d.id) || [...prev].some((p) => seen.has(p))) seen.add(d.id);
    else if (!prev.size) roots++;
  }
  const first = {
    reachable: seen.size,
    notReached: docs.length - seen.size,
    roots,
    rootsNeeded: Math.max(0, roots - allowed),
  };
  // For backfill the best possible additional seeds cover the largest unseeded components first.
  seen.clear();
  const sizes: number[] = [];
  let mixed = 0,
    largest = 0,
    reachable = 0;
  for (const d of docs) {
    if (seen.has(d.id)) continue;
    const group = new Set([d.id]);
    for (const id of group) {
      seen.add(id);
      for (const n of neighbors.get(id)!) group.add(n);
    }
    largest = Math.max(largest, group.size);
    const known = new Set<string>();
    for (const id of group) {
      const labels = new Set(refs.filter((r) => r.meetingId === id).map((r) => r.scopeId));
      if (labels.size === 1) known.add([...labels][0]);
    }
    if (known.size > 1) mixed++;
    if ([...group].some((id) => input.covered.back.has(id))) reachable += group.size;
    else sizes.push(group.size);
  }
  let deficit = docs.length - reachable - allowed,
    rootsNeeded = 0;
  for (const size of sizes.sort((a, b) => b - a)) {
    if (deficit <= 0) break;
    deficit -= size;
    rootsNeeded++;
  }
  return {
    first,
    back: {
      reachable,
      notReached: docs.length - reachable,
      rootsNeeded,
      mixed,
      largest,
      unseeded: sizes.length,
    },
  };
}

type Input = {
  network?: Hop[];
  workspace: string;
  docs: Doc[];
  edges: Edge[];
  anchors: Awaited<ReturnType<typeof readActionAnchors>>;
  catalog: { workspace: string; id: string; kind: string; status: string; createdAt?: string }[];
  refs: { meetingId: string; scopeId: string; kind: string; confirmed?: boolean; boundAt?: string }[];
  deny: ReadonlySet<string>;
  covered: { first: ReadonlySet<string>; back: ReadonlySet<string> };
};

export async function readWorkLinks(db: SuggestDb, ws: string, ids: string[]): Promise<Edge[]> {
  if (!ws || !ids.length) return [];
  const result = await db.query(
    `SELECT workspace_id::text AS workspace,meeting_id::text AS meeting,rel,
 src_type||':'||src_id::text AS source,dst_type||':'||dst_id::text AS target,
 evidence->0->>'quote' AS quote,ARRAY(SELECT (x->>'turn')::int FROM jsonb_array_elements(
 CASE WHEN jsonb_typeof(evidence)='array' THEN evidence ELSE '[]'::jsonb END) x
 WHERE (x->>'turn') ~ '^[0-9]{1,8}$') AS turns
 FROM mn_relations WHERE workspace_id=$1 AND meeting_id::text=ANY($2::text[])
 AND layer='L2' AND status='active' AND src_type=dst_type AND
 ((rel='same_as' AND src_type IN ('mn.commitment','mn.decision')) OR
 (rel='reaffirms' AND src_type='mn.decision'))`,
    [ws, ids],
  );
  return result.rows;
}

function index(input: Input, docs: Doc[]) {
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const nodes = new Map<string, { d: Doc; n: BusinessNode; anchored: boolean }>();
  const locators = new Map<string, ReturnType<typeof sourceLocator>>();
  for (const d of docs) {
    const locate = sourceLocator(d.text);
    locators.set(d.id, locate);
    const anchors = input.anchors.filter((a) => a.workspace === input.workspace && a.meeting === d.id);
    for (const n of d.nodes) {
      if (!n.key || !['mn.commitment', 'mn.decision'].includes(n.kind)) continue;
      const turns = anchors.filter((a) => a.key === n.key).flatMap((a) => a.turns);
      const anchored = !!(n.originalAction && n.sourceText?.trim() && n.quote && locate(n.quote, turns));
      nodes.set(n.key, { d, n, anchored });
    }
  }
  const seen = new Set<string>();
  return input.edges.flatMap((e) => {
    if (e.workspace !== input.workspace) return [];
    const a = nodes.get(e.source),
      b = nodes.get(e.target);
    if (
      !a ||
      !b ||
      a.n.kind !== b.n.kind ||
      a.d.id !== e.meeting ||
      families.get(a.d.id) === families.get(b.d.id)
    )
      return [];
    if (e.rel !== 'same_as' && !(e.rel === 'reaffirms' && a.n.kind === 'mn.decision')) return [];
    if (!a.d.day || !b.d.day || b.d.day >= a.d.day) return [];
    const valid = !!(a.anchored && b.anchored && e.quote && locators.get(a.d.id)!(e.quote, e.turns));
    const key = JSON.stringify([e.source, e.target, e.rel, valid]);
    if (seen.has(key)) return [];
    seen.add(key);
    const owner = a.n.kind === 'mn.commitment';
    const actors =
      owner && a.n.actor && b.n.actor
        ? a.n.actor === b.n.actor
          ? 'stable'
          : 'changed'
        : owner
          ? 'unknown'
          : 'decision';
    return [{ a: a.d, b: b.d, e, valid, actors }];
  });
}

const count = () => ({ hit: 0, conflict: 0, unknown: 0, ambiguous: 0 });

// All projections are diagnostics. A binding of the earlier meeting is a proxy,
// never a project assignment of an action. Predictions cannot seed another row.
export function replayWorkArchive(input: Input) {
  const ws = input.workspace;
  if (!ws) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === ws);
  const links = index(input, docs);
  const active = new Map(
    input.catalog
      .filter((s) => s.workspace === ws && s.kind === 'project' && s.status === 'active')
      .map((s) => [s.id, s]),
  );
  const refs = input.refs.filter(
    (r) => r.kind === 'project' && active.has(r.scopeId) && !input.deny.has(r.meetingId + ':' + r.scopeId),
  );
  function evaluate(mode: 'first' | 'back' | 'reverse' | 'hindsight') {
    const first = mode === 'first',
      reverse = mode === 'reverse';
    const covered = first ? input.covered.first : input.covered.back;
    const out = {
      total: docs.length,
      baseline: 0,
      linked: 0,
      upper: 0,
      valid: 0,
      same: 0,
      reaffirmed: 0,
      actorChanged: 0,
      actorMissing: 0,
      fork: 0,
      merge: 0,
      eligible: 0,
      noArchive: 0,
      contested: 0,
      vetoed: 0,
      picked: 0,
      project: count(),
      uniqueSource: count(),
      operatorTarget: count(),
    };
    for (const target of docs) {
      if (covered.has(target.id)) {
        out.baseline++;
        continue;
      }
      const incoming = links.filter(
        (l) =>
          (reverse ? l.b : l.a).id === target.id && (!first || (l.b.when && l.a.when && l.b.when < l.a.when)),
      );
      if (!incoming.length) continue;
      out.linked++;
      const valid = incoming.filter((l) => l.valid);
      if (!valid.length) continue;
      out.valid++;
      out.same += Number(valid.some((l) => l.e.rel === 'same_as'));
      out.reaffirmed += Number(valid.some((l) => l.e.rel === 'reaffirms'));
      // Only branching in a single later meeting is a possible split. Repeated
      // mentions in separate meetings are not evidence of delegation or splitting.
      const fork = valid.some((l) =>
        valid.some((k) => k.a.id === l.a.id && k.e.target === l.e.target && k.e.source !== l.e.source),
      );
      const merge = valid.some((l) =>
        (reverse ? links : valid).some(
          (k) => k.valid && k.e.source === l.e.source && k.e.target !== l.e.target,
        ),
      );
      const changed = valid.some((l) => l.actors === 'changed'),
        unknown = valid.some((l) => l.actors === 'unknown');
      out.fork += Number(fork);
      out.merge += Number(merge);
      out.actorChanged += Number(changed);
      out.actorMissing += Number(unknown);
      if (fork || merge || changed || unknown) continue;
      out.eligible++;
      const sources = new Set(valid.map((l) => (reverse ? l.a : l.b).id));
      const seeds = refs.filter((r) => {
        if (!sources.has(r.meetingId)) return false;
        if (mode === 'hindsight') return true;
        if (!r.confirmed || !r.boundAt) return false;
        const created = active.get(r.scopeId)?.createdAt;
        return !first || !!(created && created < target.when && r.boundAt < target.when);
      });
      const distinct = new Set(seeds.map((r) => r.scopeId));
      if (distinct.size > 1) {
        out.contested++;
        continue;
      }
      if (!distinct.size || new Set(seeds.map((r) => r.meetingId)).size !== sources.size) {
        out.noArchive++;
        continue;
      }
      const [pick] = distinct;
      if (input.deny.has(target.id + ':' + pick)) {
        out.vetoed++;
        continue;
      }
      out.picked++;
      const labels = refs.filter((r) => r.meetingId === target.id);
      const ids = new Set(labels.map((r) => r.scopeId));
      const result = !ids.size ? 'unknown' : ids.size > 1 ? 'ambiguous' : ids.has(pick) ? 'hit' : 'conflict';
      out.project[result]++;
      if (sources.size === 1) out.uniqueSource[result]++;
      if (labels.some((r) => r.confirmed)) out.operatorTarget[result]++;
    }
    out.upper = out.baseline + out.linked;
    return out;
  }
  return {
    optimistic: reach(input, docs, refs),
    first: evaluate('first'),
    back: evaluate('back'),
    reverse: evaluate('reverse'),
    hindsight: evaluate('hindsight'),
  };
}

import { pairSpeech, type Study } from './meeting-action-control.js';
import { feedbackFreeReport } from './meeting-feedback-free.js';
import { freezeStack } from './meeting-stack.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';

type Activity = Study['actions'][number];
type Doc = Study['docs'][number];
type Feedback = Pick<Parameters<typeof freezeStack>[0], 'refs' | 'deny'>;
type Person = { id: string; workspace: string; at: string };
export type AssignmentInput = Study & { people: Person[] };
type Recorded = { a: Activity; at: string; turn: number };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const family = (d: Doc) => d.family || d.id;
export async function readAssignmentPeople(
  db: SuggestDb,
  workspace: string,
  actions: Activity[],
): Promise<Person[]> {
  const ids = [...new Set(actions.flatMap((a) => (a.workspace === workspace && a.actor ? [a.actor] : [])))];
  if (!workspace || !ids.length) return [];
  return (
    await db.query(
      `SELECT p.id::text AS id,p.workspace_id::text AS workspace,
   to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
   FROM mn_people p WHERE p.workspace_id=$1 AND p.id=ANY($2::uuid[])
   AND p.metadata->>'is_person' IS DISTINCT FROM 'false'
   AND coalesce(p.metadata->>'person_kind','person')='person'`,
      [workspace, ids],
    )
  ).rows;
}

// Count only fragments present both in the Stage statement and in its own
// independently located speech. Mask the recorded actor before comparing work.
function maskActor(a: Activity) {
  return (s: string) => (a.rawName?.trim() ? norm(s).replaceAll(norm(a.rawName), ' ') : norm(s));
}
function fragments(a: Activity) {
  const mask = maskActor(a);
  const quote = mask(a.quote),
    result = new Set<string>();
  for (const w of mask(a.statement!).match(/[\p{L}\p{N}]+/gu) ?? [])
    for (let i = 1; i < w.length; i++) {
      const term = w.slice(i - 1, i + 1);
      if (/\p{L}/u.test(term) && quote.includes(term)) result.add(term);
    }
  return result;
}
type Point = {
  key: string;
  turn: number;
  vector?: number[];
  actor: string;
  terms: Set<string>;
  quote: string;
  statement: string;
  at: string;
  role: string;
};
type Link = { source: string; score: number; project?: string };
type Mode = 'anyOwner' | 'singleOrTeam' | 'assigned' | 'hidden' | 'swapped';
// Match without replacement per target action and source meeting. Limit
// each distinct quote to one opportunity and break ties without using content.
function pairOwners(t: Point, peers: Point[]) {
  const usable = new Map<string, Point>();
  for (const b of peers) {
    if (t.quote.includes(b.quote) || b.quote.includes(t.quote)) continue;
    if (!usable.has(b.quote) || usable.get(b.quote)!.key > b.key) usable.set(b.quote, b);
  }
  const all = [...usable.values()];
  const alternatives = all.filter((b) => b.actor !== t.actor);
  const edges = all
    .filter((a) => a.actor === t.actor)
    .flatMap((a) => alternatives.map((b) => ({ a, b, distance: Math.abs(a.turn - b.turn) })));
  edges.sort(
    (x, y) => x.distance - y.distance || x.a.key.localeCompare(y.a.key) || x.b.key.localeCompare(y.b.key),
  );
  const paired = new Set<Point>();
  for (const { a, b } of edges)
    if (!paired.has(a) && !paired.has(b)) {
      paired.add(a);
      paired.add(b);
    }
  return paired;
}
type Work = Pick<Point, 'quote' | 'terms' | 'vector'>;
export function compareWork(a: Work, b: Work) {
  if (a.quote.includes(b.quote) || b.quote.includes(a.quote)) return 0;
  if (a.vector || b.vector) {
    if (!a.vector?.length || b.vector?.length !== a.vector.length) return 0;
    let dot = 0;
    for (let i = 0; i < a.vector.length; i++) dot += a.vector[i] * b.vector[i];
    return dot;
  }
  let count = 0;
  for (const t of a.terms) if (b.terms.has(t)) count++;
  return count >= 2 ? count / Math.sqrt(a.terms.size * b.terms.size) : 0;
}

// Pick a source with no access to meeting bindings, including those of the
// source. A tie between meetings or different claims cannot be broken by labels.
function top(list: Link[]) {
  const sorted = list.filter((l) => l.score > 0).sort((a, b) => b.score - a.score);
  const best = sorted[0];
  if (!best || sorted.some((l) => l.score === best.score && l.source !== best.source)) return;
  if (sorted.some((l) => l.score === best.score && l.project !== best.project))
    return { ...best, project: undefined };
  return best;
}
export function assignedActions(
  x: AssignmentInput,
  records: Recorded[],
  first: boolean,
  vectors?: Map<Activity, number[]>,
) {
  const docs = new Map(x.docs.filter((d) => d.workspace === x.workspace).map((d) => [d.id, d]));
  const people = new Map<string, Person | null>();
  for (const p of x.people)
    if (p.workspace === x.workspace && p.id) people.set(p.id, people.has(p.id) ? null : p);
  const pool = new Map<string, Point[]>();
  const roles = new Map<string, Set<string>>();
  for (const { a, at, turn } of records) {
    const doc = docs.get(a.meeting),
      p = a.actor && people.get(a.actor);
    const role = a.task ? 'mn.commitment:' : 'mn.decision:';
    if (
      !doc ||
      a.workspace !== x.workspace ||
      !p ||
      !a.key.startsWith(role) ||
      !a.statement ||
      veto.test(a.statement) ||
      (first && (!p.at || p.at > at))
    )
      continue;
    const quote = norm(a.quote),
      statement = norm(a.statement);
    const id = JSON.stringify([doc.id, role, quote]);
    const owners = roles.get(id) ?? new Set<string>();
    owners.add(p.id);
    roles.set(id, owners);
    const list = pool.get(doc.id) ?? [];
    list.push({
      key: a.key,
      turn,
      vector: vectors?.get(a),
      actor: p.id,
      terms: fragments(a),
      quote,
      statement,
      at,
      role,
    });
    pool.set(doc.id, list);
  }
  for (const [id, items] of pool) {
    const rows = items.filter((b) => roles.get(JSON.stringify([id, b.role, b.quote]))?.size === 1);
    if (rows.length) pool.set(id, rows);
    else pool.delete(id);
  }
  return pool;
}
function assignmentTrial(
  x: AssignmentInput,
  records: Recorded[],
  first: boolean,
  vectors?: Map<Activity, number[]>,
) {
  const docs = new Map(x.docs.filter((d) => d.workspace === x.workspace).map((d) => [d.id, d]));
  const pass = first ? 'first' : 'back';
  const empty = {
    workspace: x.workspace,
    docs: x.docs,
    catalog: x.catalog,
    roots: new Set<string>(),
    refs: [],
    deny: new Set<string>(),
  };
  const frozen = freezeStack(empty, [{ name: 'base', rows: x.base[pass] }], first);
  const pool = assignedActions(x, records, first, vectors);
  const choices: Record<Mode, Map<string, Link>> = {
    anyOwner: new Map(),
    singleOrTeam: new Map(),
    assigned: new Map(),
    hidden: new Map(),
    swapped: new Map(),
  };
  const names = x.catalog.filter((c) => c.workspace === x.workspace);
  const reach = { actions: pool.size, uncovered: 0, shared: 0, beforeIntake: 0, paired: 0, pairs: 0 };
  for (const [id, targets] of pool) {
    if (frozen.kept.has(id) || (first && !x.triggers.has(id))) continue;
    const q = docs.get(id)!;
    reach.uncovered++;
    const options: Record<Mode, Link[]> = {
      anyOwner: [],
      singleOrTeam: [],
      assigned: [],
      hidden: [],
      swapped: [],
    };
    let shared = false,
      prior = false,
      paired = false;
    // Both controls see the same source meetings, people, role and text.
    // The number of possible partners cannot give either side extra attempts.
    for (const [source, points] of pool) {
      const d = docs.get(source)!;
      if (family(d) === family(q) || (first && (d.when >= q.when || points[0].at >= targets[0].at))) continue;
      for (const t of targets) {
        const peers = points.filter((b) => b.role === t.role);
        const common = peers.some((b) => b.actor === t.actor);
        shared ||= common;
        if (common && points[0].at < q.when) prior = true;
        const team = pairOwners(t, peers);
        paired ||= team.size > 0;
        reach.pairs += team.size / 2;
        for (const b of peers) {
          const score = compareWork(t, b);
          if (!score) continue;
          const matches = names.filter((c) => {
            const n = norm(c.name);
            return (
              c.kind === 'project' &&
              (!first || (c.createdAt && c.createdAt < q.when)) &&
              eligibleSubject(n, b.quote, b.quote) &&
              eligibleSubject(n, b.statement, b.statement)
            );
          });
          const project = matches.length === 1 && matches[0].status === 'active' ? matches[0].id : undefined;
          const link = { source, score, project };
          options.anyOwner.push(link);
          if (b.actor === t.actor) options.singleOrTeam.push(link);
          if (!team.has(b)) continue;
          options.hidden.push(link);
          options[b.actor === t.actor ? 'assigned' : 'swapped'].push(link);
        }
      }
    }
    if (shared) reach.shared++;
    if (first && prior) reach.beforeIntake++;
    if (paired) reach.paired++;
    for (const mode of Object.keys(options) as Mode[]) {
      const choice = top(options[mode]);
      if (choice) choices[mode].set(id, choice);
    }
  }
  return (feedback: Feedback) => {
    const grade = freezeStack({ ...empty, ...feedback }, [], first);
    const refs = grade.refs.filter((r) => r.kind === 'project' && docs.has(r.meetingId));
    const projects = (id: string) => refs.filter((r) => r.meetingId === id).map((r) => r.scopeId);
    function sourceProject(id: string, source: string) {
      const q = docs.get(id)!,
        s = docs.get(source)!;
      const candidates = refs.filter((r) => {
        const d = docs.get(r.meetingId)!;
        const at = grade.active.get(r.scopeId)?.createdAt;
        return (
          family(d) === family(s) &&
          (!first ||
            (d.when &&
              d.when < q.when &&
              at &&
              at < q.when &&
              r.boundAt &&
              r.boundAt >= d.when &&
              r.boundAt < q.when))
        );
      });
      const pick = candidates.find((r) => r.meetingId === source);
      if (pick && candidates.every((r) => r.scopeId === pick.scopeId)) return pick.scopeId;
    }
    function summarize(links: Map<string, Link>) {
      const related = { same: 0, different: 0, unknown: 0 };
      const direct = new Map<string, string>(),
        assisted = new Map<string, string>();
      let veto = 0,
        directVeto = 0;
      for (const [id, link] of links) {
        const a = projects(id),
          b = projects(link.source);
        if (!a.length || !b.length) related.unknown++;
        else if (a.some((s) => b.includes(s))) related.same++;
        else related.different++;
        if (link.project) {
          if (
            feedback.deny.has(id + ':' + link.project) ||
            feedback.deny.has(link.source + ':' + link.project)
          )
            directVeto++;
          else direct.set(id, link.project);
        }
        const scope = sourceProject(id, link.source);
        if (!scope) continue;
        if (feedback.deny.has(id + ':' + scope)) veto++;
        else assisted.set(id, scope);
      }
      const score = (rows: Map<string, string>) => {
        const r = freezeStack(
          { ...empty, ...feedback },
          [{ name: 'gain', rows: [...rows].map(([meeting, scope]) => ({ meeting, scope })) }],
          first,
        );
        const { covered, project } = r.score(r.kept);
        return { covered, project };
      };
      return {
        selected: links.size,
        related,
        direct: score(direct),
        assisted: score(assisted),
        veto,
        directVeto,
      };
    }
    function comparison(actual: Map<string, Link>, control: Map<string, Link>) {
      const counts = { sameSource: 0, assignedOnly: 0, controlOnly: 0, both: 0, neither: 0, unknown: 0 };
      for (const [id, a] of actual) {
        const b = control.get(id);
        if (!b) continue;
        if (a.source === b.source) {
          counts.sameSource++;
          continue;
        }
        const q = projects(id),
          one = projects(a.source),
          two = projects(b.source);
        if (!q.length || !one.length || !two.length) {
          counts.unknown++;
          continue;
        }
        const yes = one.some((s) => q.includes(s)),
          no = two.some((s) => q.includes(s));
        counts[yes ? (no ? 'both' : 'assignedOnly') : no ? 'controlOnly' : 'neither']++;
      }
      return counts;
    }
    return {
      reach,
      assignedVsSwapped: comparison(choices.assigned, choices.swapped),
      ownerVsAny: comparison(choices.singleOrTeam, choices.anyOwner),
      confirmedMisbindings: null,
      anyOwner: summarize(choices.anyOwner),
      singleOrTeam: summarize(choices.singleOrTeam),
      assigned: summarize(choices.assigned),
      hidden: summarize(choices.hidden),
      swapped: summarize(choices.swapped),
    };
  };
}

// The local encoder processes each action separately. It never receives
// meeting identifiers, actor IDs, the directory or reference labels.
export async function assignmentReport(
  x: AssignmentInput,
  load: () => Promise<Feedback>,
  encode: (texts: string[]) => Promise<number[][][]>,
) {
  const first: Recorded[] = [],
    back: Recorded[] = [];
  pairSpeech(x, true, undefined, undefined, first);
  pairSpeech(x, false, undefined, undefined, back);
  const actions = [...new Set([...first, ...back].map((r) => r.a))];
  const texts = actions.map((a) => [a.statement!, a.quote].map(maskActor(a)).join('\n'));
  const unique = [...new Set(texts)];
  const encoded = unique.length ? await encode(unique) : [];
  if (encoded.length !== unique.length) throw Error('incomplete action vectors');
  const vectors = new Map(unique.map((s, i) => [s, encoded[i][0] ?? []]));
  const index = new Map(actions.map((a, i) => [a, vectors.get(texts[i])!]));
  function block(rows: Recorded[], early: boolean) {
    const lexical = assignmentTrial(x, rows, early),
      semantic = assignmentTrial(x, rows, early, index);
    return (feedback: Feedback) => ({ lexical: lexical(feedback), semantic: semantic(feedback) });
  }
  const arrive = block(first, true),
    replay = block(back, false);
  const pending = Promise.resolve().then(load);
  const base = await feedbackFreeReport(x, () => pending);
  const feedback = await pending;
  return {
    total: base.total,
    first: { baseline: base.first.afterVeto, ...arrive(feedback) },
    back: { baseline: base.back.afterVeto, ...replay(feedback) },
  };
}

// Keep actor-independent evidence separate from verified assignments.
type Grounded = Map<string, Pick<Point, 'key' | 'quote' | 'statement' | 'terms' | 'turn' | 'at'>[]>;
export function teamAssignments(x: AssignmentInput): {
  first: Map<string, Point[]>;
  back: Map<string, Point[]>;
  grounded?: { first: Grounded; back: Grounded };
} {
  const grounded: Record<'first' | 'back', Grounded> = { first: new Map(), back: new Map() };
  const pass = (first: boolean) => {
    const records: Recorded[] = [];
    pairSpeech(x, first, undefined, undefined, records);
    // Keep verifiable work even when the speaker has no roster identity.
    const pool = first ? grounded.first : grounded.back;
    for (const { a, turn, at } of records) {
      if (
        !a.statement ||
        veto.test(a.statement) ||
        !a.key.startsWith(a.task ? 'mn.commitment:' : 'mn.decision:')
      )
        continue;
      const list = pool.get(a.meeting) ?? [];
      list.push({
        key: a.key,
        turn,
        at,
        quote: norm(a.quote),
        statement: norm(a.statement),
        terms: fragments(a),
      });
      pool.set(a.meeting, list);
    }
    return assignedActions(x, records, first);
  };
  return { first: pass(true), back: pass(false), grounded };
}

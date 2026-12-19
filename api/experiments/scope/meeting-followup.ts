import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  activityLocator,
  visibleActivityTurns,
} from '../../src/modules/meeting-notes/scope/activityTurns.js';
import {
  evolutionFamilies,
  verifiedEvolution,
  type EvolutionInput,
} from '../../scripts/knowledge/scope/evolutionGraph.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';
import { eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { pairSpeech } from '../../scripts/knowledge/meeting-action-control.js';
import { assignedActions, type AssignmentInput } from '../../scripts/knowledge/meeting-assignment-control.js';
import { feedbackFreeReport } from '../../scripts/knowledge/meeting-feedback-free.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

import { sourceRanking, type RegistryInput } from './meeting-source-ranking.js';
import type { Sample } from '../../scripts/knowledge/meeting-witness-transfer.js';
import { implementationQuotes, type Implementation, type Witness } from './meeting-implementation.js';

type Input = AssignmentInput &
  RegistryInput &
  Partial<Pick<Sample, 'facts' | 'endpoints'>> & {
    implementations?: Implementation[];
    days: ReadonlyMap<string, string>;
  };
type Feedback = Pick<Parameters<typeof freezeStack>[0], 'refs' | 'deny'>;
type Graph = Pick<EvolutionInput, 'nodes' | 'edges'>;
type Audited = (Graph['edges'][number] & { prior: string })[];
type Doc = EvolutionInput['docs'][number];
type Action = Input['actions'][number];
type RecordPoint = { a: Action; at: string; turn: number };
type Item = {
  doc: Doc;
  at: string;
  key: string;
  quote: string;
  statement: string;
  restored?: boolean;
  terms: string[];
  unique: string[];
};
type Answer = { item: Item; score: number; turn: number };
type Mode = 'all' | 'distinct';
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const day = (s: string) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

export async function readQuestions(db: SuggestDb, ws: string, ids: string[]): Promise<Action[]> {
  if (!ws || !ids.length) return [];
  return (
    await db.query(
      `SELECT q.workspace_id::text AS workspace,a.id AS meeting,'mn.question:'||q.id::text AS key,
     q.metadata->>'quote' AS quote,q.anchor_turns AS turns,q.text AS statement, q.owner_person_id::text AS actor,q.owner_raw_name AS "rawName",
     to_char(q.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created,
     to_char(q.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed
     FROM mn_open_questions q JOIN assets a ON a.id=q.first_raised_meeting_id::text AND a.workspace_id=$1
     WHERE q.workspace_id=$1 AND a.id=ANY($2::text[]) AND q.source='staged' AND q.node_status='active'
     AND q.retracted_at IS NULL AND q.confidentiality IN ('public','internal')
     AND q.metadata->>'origin' IS DISTINCT FROM 'summary' AND NOT (q.metadata ? 'summaryConflict')
     AND q.metadata->>'quote' IS NOT NULL AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
     AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
     ORDER BY a.id,q.id`,
      [ws, ids],
    )
  ).rows;
}

function triples(s: string) {
  return new Set(
    Array.from(s.matchAll(/(?=([\p{L}\p{N}]{3}))/gu), (m) => m[1]).filter((t) => /\p{L}/u.test(t)),
  );
}

// Comparing siblings from the same meeting removes terms shared by several
// tasks without looking at any later meeting, project or alignment.
function earlierItems(records: RecordPoint[], docs: Map<string, Doc>, recovered: Witness[]) {
  const items: Item[] = [];
  const counts = new Map<string, Map<string, number>>();
  for (const { a, at } of records) {
    const doc = docs.get(a.meeting);
    if (
      !doc ||
      !day(doc.day) ||
      !a.statement ||
      veto.test(a.statement) ||
      !/^mn\.(question|commitment):/.test(a.key)
    )
      continue;
    const quote = norm(a.quote),
      statement = norm(a.statement);
    const terms = [...triples(statement)].filter((t) => quote.includes(t));
    items.push({ doc, at, key: a.key, quote, statement, terms, unique: [] });
  }
  for (const { meeting, key, at, quote } of recovered) {
    const doc = docs.get(meeting);
    if (!doc || !day(doc.day)) continue;
    items.push({
      doc,
      at,
      key,
      quote,
      statement: '',
      restored: true,
      terms: [...triples(quote)],
      unique: [],
    });
  }
  for (const { doc, terms } of items) {
    const freq = counts.get(doc.id) ?? new Map<string, number>();
    for (const t of terms) freq.set(t, (freq.get(t) ?? 0) + 1);
    counts.set(doc.id, freq);
  }
  for (const i of items) i.unique = i.terms.filter((t) => counts.get(i.doc.id)!.get(t) === 1);
  return items;
}

function rank(items: Item[], d: Doc, mode: Mode) {
  const index = new Map<string, Item[]>();
  for (const i of items)
    for (const t of mode === 'all' ? i.terms : i.unique) {
      const list = index.get(t) ?? [];
      list.push(i);
      index.set(t, list);
    }
  const best = new Map<Item, Answer>();
  const turns = visibleActivityTurns(d.text, buildStage0({ content: d.text }).turns);
  for (const turn of turns) {
    if (veto.test(turn.text)) continue;
    const line = norm(turn.text);
    const features = triples(line);
    const count = new Map<Item, number>();
    for (const t of features)
      for (const item of index.get(t) ?? []) count.set(item, (count.get(item) ?? 0) + 1);
    for (const [item, n] of count) {
      if (n < 2 || line.includes(item.quote) || item.quote.includes(line)) continue;
      // Keep the denominator fixed in both arms. Only the shared terms are removed.
      const score = n / Math.sqrt(item.terms.length * features.size);
      if (score > (best.get(item)?.score ?? 0)) best.set(item, { score, item, turn: turn.n });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}
function winner(sorted: Answer[]) {
  return sorted[0]?.score > 0 && sorted[0].score !== sorted[1]?.score ? sorted[0] : undefined;
}

// A live, re-anchored item may have changed since the last analysis. This
// third arm cannot stand in for either historical prediction.
function liveItems(x: Input, docs: Map<string, Doc>) {
  const points: RecordPoint[] = [];
  const locators = new Map<string, ReturnType<typeof activityLocator>>();
  for (const a of x.actions) {
    const d = docs.get(a.meeting);
    if (
      !d?.text ||
      !d.when ||
      a.workspace !== x.workspace ||
      !a.quote?.trim() ||
      !a.created ||
      a.created < d.when ||
      !a.changed ||
      a.changed < a.created ||
      !/^mn\.(question|commitment):/.test(a.key)
    )
      continue;
    if (!locators.has(d.id)) locators.set(d.id, activityLocator(d.text));
    const hit = locators.get(d.id)!(a.quote, a.turns);
    if (hit && !veto.test(hit.context)) points.push({ at: a.changed, a, turn: hit.turn });
  }
  return points;
}
function predict(
  x: Input,
  docs: Map<string, Doc>,
  pass: 'first' | 'back' | 'current',
  search: { shortlist: Map<string, Set<string>>; records: RecordPoint[] },
  recovered: Witness[] = [],
) {
  const first = pass === 'first';
  const { shortlist, records } = search;
  const assigned = assignedActions(x, records, first);
  const items = earlierItems(pass === 'current' ? liveItems(x, docs) : records, docs, recovered);
  const known = new Set(
    records.filter(({ a }) => !a.key.startsWith('mn.question:')).map(({ a }) => a.meeting),
  );
  const kept = items.filter((i) => i.restored);
  const ids = new Set(kept.map((i) => i.doc.id));
  const empty = {
    workspace: x.workspace,
    docs: [...docs.values()],
    catalog: x.catalog,
    roots: new Set<string>(),
    refs: [],
    deny: new Set<string>(),
  };
  const baseline = freezeStack(empty, [{ name: 'base', rows: x.base[first ? 'first' : 'back'] }], first);
  const outcomes = new Map<string, { candidates: Item[]; all: Answer[]; distinct: Answer[] }>();
  for (const d of docs.values()) {
    if (!day(d.day) || !d.text || (first && (!d.when || !x.triggers.has(d.id)))) continue;
    const candidates = items.filter(
      (i) => i.doc.day < d.day && i.doc.family !== d.family && (!first || i.at < d.when),
    );
    if (!candidates.length) continue;
    outcomes.set(d.id, {
      candidates,
      all: rank(candidates, d, 'all'),
      distinct: rank(candidates, d, 'distinct'),
    });
  }
  function arm(mode: Mode) {
    const links = new Map<string, Item>();
    const direct: { meeting: string; scope: string; source: string }[] = [];
    for (const [id, trial] of outcomes) {
      const pick = winner(trial[mode])?.item;
      if (!pick || baseline.kept.has(id)) continue;
      links.set(id, pick);
      if (pick.restored) continue;
      const names = x.catalog.filter(
        (s) =>
          s.workspace === x.workspace &&
          (!first || (s.createdAt && s.createdAt < docs.get(id)!.when)) &&
          eligibleSubject(norm(s.name), pick.quote, pick.quote) &&
          eligibleSubject(norm(s.name), pick.statement, pick.statement),
      );
      if (names.length === 1 && names[0].status === 'active')
        direct.push({ meeting: id, scope: names[0].id, source: pick.doc.id });
    }
    return (edges: Audited, feedback: Feedback) => {
      const rows: Proposal[] = direct.filter(
        (r) => !feedback.deny.has(r.source + ':' + r.scope) && !feedback.deny.has(r.meeting + ':' + r.scope),
      );
      const grade = freezeStack({ ...empty, ...feedback }, [{ name: 'additional', rows }], first);
      const projects = (id: string) =>
        grade.refs.filter((r) => r.kind === 'project' && r.meetingId === id).map((r) => r.scopeId);
      function compare(id: string, source: string) {
        const a = projects(id),
          b = projects(source);
        if (!a.length || !b.length) return 'unknown';
        return a.some((s) => b.includes(s)) ? 'same' : 'different';
      }
      const audit = {
        project: { same: 0, different: 0, unknown: 0 },
        shortlist: { included: 0, exact: 0 },
        eligible: 0,
        restored: 0,
        restoredExact: 0,
        siblings: 0,
        withinSource: 0,
        exact: 0,
        exactTurn: 0,
        siblingInstead: 0,
        otherMeeting: 0,
        unselected: 0,
      };
      const gaps = new Set<string>();
      for (const e of edges) {
        const trial = outcomes.get(e.meeting);
        const old = trial?.candidates.find((i) => i.key === e.to && i.doc.id === e.prior);
        if (!trial || !old) continue;
        audit.eligible++;
        const sources = shortlist.get(e.meeting);
        if (sources?.has(old.doc.id)) {
          audit.shortlist.included++;
          if (winner(trial[mode].filter((a) => sources.has(a.item.doc.id)))?.item === old)
            audit.shortlist.exact++;
        }
        if (old.restored) audit.restored++;
        audit.project[compare(e.meeting, old.doc.id)]++;
        if (!baseline.kept.has(e.meeting)) gaps.add(e.meeting);
        if (trial.candidates.some((i) => i !== old && i.doc.id === old.doc.id)) {
          audit.siblings++;
          if (winner(trial[mode].filter((a) => a.item.doc.id === old.doc.id))?.item === old)
            audit.withinSource++;
        }
        const picked = winner(trial[mode]);
        if (!picked) audit.unselected++;
        else if (picked.item === old) {
          audit.exact++;
          if (old.restored) audit.restoredExact++;
          if (e.turns.includes(picked.turn)) audit.exactTurn++;
        } else if (picked.item.doc.id === old.doc.id) audit.siblingInstead++;
        else audit.otherMeeting++;
      }
      const related = { same: 0, different: 0, unknown: 0 };
      let withoutActor = 0,
        questions = 0;
      for (const [id, item] of links) {
        if (!assigned.has(id)) withoutActor++;
        if (item.key.startsWith('mn.question:')) questions++;
        related[compare(id, item.doc.id)]++;
      }
      return {
        selected: links.size,
        withoutActor,
        questions,
        related,
        direct: grade.score(grade.kept),
        vetoed: direct.length - rows.length,
        audit: {
          ...audit,
          gaps: gaps.size,
          withoutActor: [...gaps].filter((id) => !assigned.has(id)).length,
        },
      };
    };
  }
  const all = arm('all'),
    distinct = arm('distinct');
  return (edges: Audited, feedback: Feedback) => ({
    recovery: {
      items: kept.length,
      meetings: ids.size,
      withoutAction: [...ids].filter((id) => !known.has(id)).length,
      verifiedBody: new Set(
        recovered.filter((i) => i.verifiedBody && ids.has(i.meeting)).map((i) => i.meeting),
      ).size,
    },
    eligible: outcomes.size,
    items: items.length,
    all: all(edges, feedback),
    distinct: distinct(edges, feedback),
  });
}

// The historical aligner may have used Scope hints. Read it only after both
// predictions are frozen, and use it solely as an item-level diagnostic.
export async function followupReport(
  x: Input,
  loadGraph: () => Promise<Graph>,
  loadFeedback: () => Promise<Feedback>,
) {
  const dated = x.docs
    .filter((d) => d.workspace === x.workspace)
    .map((d) => ({ ...d, day: x.days.get(d.id) ?? '' }));
  const family = evolutionFamilies(dated);
  const docs = new Map(dated.map((d) => [d.id, { ...d, family: family.get(d.id) ?? d.id }]));
  if (!x.workspace || docs.size !== dated.length) throw Error('ambiguous workspace sample');
  function evidence(first: boolean) {
    const records: RecordPoint[] = [];
    pairSpeech(x, first, undefined, undefined, records);
    const recovered = implementationQuotes(x, first);
    const speech = [
      ...records.map(({ a, turn }) => ({ meeting: a.meeting, turn, quote: a.quote })),
      ...recovered,
    ];
    return { records, recovered, speech };
  }
  const early = evidence(true),
    late = evidence(false);
  const ranked = sourceRanking(x, docs, early.speech, late.speech);
  const intake = { ...early, shortlist: ranked.first.shortlist },
    review = { ...late, shortlist: ranked.back.shortlist };
  const first = predict(x, docs, 'first', intake),
    back = predict(x, docs, 'back', review),
    current = predict(x, docs, 'current', review);
  const witnessFirst = predict(x, docs, 'first', intake, early.recovered);
  const witnessBack = predict(x, docs, 'back', review, late.recovered);
  const { ordered, nodes } = verifiedEvolution({
    workspace: x.workspace,
    docs: [...docs.values()],
    runs: new Map(),
    ...(await loadGraph()),
  });
  const locators = new Map<string, ReturnType<typeof activityLocator>>();
  const edges = ordered.flatMap((e) => {
    if (e.layer !== 'L2' || !['resolves', 're_raises', 'progresses', 'completes'].includes(e.rel)) return [];
    if (!locators.has(e.meeting)) locators.set(e.meeting, activityLocator(docs.get(e.meeting)!.text));
    const hit = locators.get(e.meeting)!(e.quote, e.turns);
    if (!hit || veto.test(hit.context)) return [];
    return [{ ...e, turns: [hit.turn], prior: nodes.get(e.to)!.meeting }];
  });
  const feedback = await loadFeedback();
  const base = await feedbackFreeReport(x, async () => feedback);
  return {
    total: base.total,
    relations: edges.length,
    source: { first: ranked.first.score(edges, feedback), back: ranked.back.score(edges, feedback) },
    confirmedMisbindings: null,
    first: { baseline: base.first.afterVeto, ...first(edges, feedback) },
    back: { baseline: base.back.afterVeto, ...back(edges, feedback) },
    current: current(edges, feedback),
    witness: { first: witnessFirst(edges, feedback), back: witnessBack(edges, feedback) },
  };
}

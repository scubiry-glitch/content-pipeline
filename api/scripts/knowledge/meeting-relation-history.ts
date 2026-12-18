import { activityLocator } from '../../src/modules/meeting-notes/scope/activityTurns.js';
import { readQuestions } from './meeting-followup.js';
import { evolutionGraph, type EvolutionInput } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import {
  readRelationVersions,
  type RelationVersion,
} from '../../src/modules/meeting-notes/runs/staged/relationVersion.js';
import { rosterForBusiness } from '../../src/modules/meeting-notes/scope/rosterForBusiness.js';
import { responsibilityStudy } from './meeting-responsibility-timeline.js';
import { readAlignmentRuns } from './meeting-parallel-actions.js';
import { readEvolution } from './meeting-evolution.js';
import { freezeStack, type Proposal } from './meeting-stack.js';
import { transcriptMentions } from './meeting-project-recall.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';

const direct = new Set(['progresses', 'completes', 'cancels', 'based_on', 'reaffirms', 'supersedes']);

// A direct proof belongs to the later meeting's first successful analysis.
// Never backdate the node globally or use a proof to open a multi-hop path.
function inspect(input: EvolutionInput, versions: RelationVersion[], relations = direct) {
  const first = new Set(
    evolutionGraph(input, true)
      .filter((p) => p.ids.length === 1)
      .map((p) => p.ids[0]),
  );
  const edges = new Map(input.edges.filter((e) => e.workspace === input.workspace).map((e) => [e.id, e]));
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const rows = new Map<string, RelationVersion[]>();
  for (const v of versions)
    if (v.workspace === input.workspace) rows.set(v.id, [...(rows.get(v.id) ?? []), v]);
  return evolutionGraph(input, false)
    .filter((p) => p.ids.length === 1 && relations.has(p.relations[0]))
    .map((path) => {
      const edge = edges.get(path.ids[0])!;
      const matches = rows.get(edge.id) ?? [];
      const row = matches.length === 1 ? matches[0] : undefined;
      const v =
        row &&
        row.meeting === path.meeting &&
        row.prior === path.prior &&
        row.from === path.start &&
        row.to === path.end &&
        row.rel === edge.rel
          ? row
          : undefined;
      const at = input.runs.get(path.meeting);
      const known = (s?: string) => !!(s && at && s <= at);
      const source = known(docs.get(path.meeting)?.when) && known(docs.get(path.prior)?.when);
      const created = source && known(v?.created) && known(v?.sourceCreated) && known(v?.targetCreated);
      const sameRun = !!v && !!at && v.sameRun && v.firstAt === at;
      const proof = created && sameRun && !!v?.stored && !!v.matched;
      const visible = first.has(edge.id);
      return {
        path,
        meeting: path.meeting,
        prior: path.prior,
        first: visible,
        back: true,
        proof,
        verified: visible || proof,
        recovered: !visible && proof,
        recorded: !!v,
        assigned: !!v?.assigned,
        hasRun: !!at,
        source,
        edgeCreated: source && known(v?.created),
        created,
        edgeCurrent: created && known(edge.at),
        sameRun: created && sameRun,
        captured: created && sameRun && !!v?.stored,
      };
    });
}
type History = ReturnType<typeof inspect>;
function summarize(rows: History) {
  const result = {
    first: 0,
    back: 0,
    verified: 0,
    recovered: 0,
    recorded: 0,
    assigned: 0,
    hasRun: 0,
    source: 0,
    edgeCreated: 0,
    created: 0,
    edgeCurrent: 0,
    sameRun: 0,
    captured: 0,
  };
  const keys = Object.keys(result) as (keyof typeof result)[];
  for (const k of keys) result[k] = new Set(rows.filter((r) => r[k]).map((r) => r.meeting)).size;
  return result;
}
export function relationHistory(input: EvolutionInput, versions: RelationVersion[]) {
  return summarize(inspect(input, versions));
}
export function directHistory(input: EvolutionInput, versions: RelationVersion[]) {
  const rows = inspect(input, versions);
  return { first: rows.filter((r) => r.verified).map((r) => r.path), back: rows.map((r) => r.path) };
}

type Question = Pick<
  Awaited<ReturnType<typeof readQuestions>>[number],
  'workspace' | 'meeting' | 'key' | 'turns' | 'quote'
>;
const questionLinks = new Set(['re_raises', 'resolves']);

// An old question may be answered under a different project. Keep these
// observations out of directHistory and never promote them into labels.
export function questionHistory(
  input: EvolutionInput,
  versions: RelationVersion[],
  questions: Question[],
  projects = new Map<string, Set<string>>(),
) {
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const edges = new Map(input.edges.filter((e) => e.workspace === input.workspace).map((e) => [e.id, e]));
  const prior = new Map<string, Question | null>();
  for (const q of questions)
    if (q.workspace === input.workspace) prior.set(q.key, prior.has(q.key) ? null : q);
  const locators = new Map<string, ReturnType<typeof activityLocator>>();
  const spoken = (id: string, item: { quote: string; turns: number[] }) => {
    const doc = docs.get(id);
    if (!doc || !item.quote || !item.turns?.length) return false;
    if (!locators.has(id)) locators.set(id, activityLocator(doc.text));
    return !!locators.get(id)!(item.quote, item.turns);
  };
  const rows = inspect(input, versions, questionLinks).flatMap((row) => {
    const q = prior.get(row.path.end),
      edge = edges.get(row.path.ids[0]);
    if (!q || q.meeting !== row.prior || !edge || !spoken(row.prior, q) || !spoken(row.meeting, edge))
      return [];
    const old = docs.get(row.prior)!.when,
      now = docs.get(row.meeting)!.when;
    // A present-day question row alone cannot prove the owner or wording
    // seen by the later meeting. Require that run's matching fingerprint.
    const verified = !!(old && now && old < now && row.proof);
    return [{ ...row, first: row.first && verified, verified, recovered: verified && !row.first }];
  });
  function report(rel: string) {
    const selected = rows.filter((row) => row.path.relations[0] === rel);
    const project = { shared: 0, different: 0, missing: 0, multiple: 0 };
    for (const row of selected) {
      const a = projects.get(row.meeting),
        b = projects.get(row.prior);
      if (!a?.size || !b?.size) project.missing++;
      else if (a.size !== 1 || b.size !== 1) project.multiple++;
      else if (a.has([...b][0])) project.shared++;
      else project.different++;
    }
    return { ...summarize(selected), edges: selected.length, project };
  }
  return { re_raises: report('re_raises'), resolves: report('resolves') };
}

export async function historyStudy(
  db: SuggestDb,
  input: LanguageInput,
  base: Record<'first' | 'back', Proposal[]>,
  deliveries: Parameters<typeof responsibilityStudy>[3] = {},
) {
  const ws = input.workspace;
  const docs = input.docs.filter((d) => d.workspace === ws),
    ids = docs.map((d) => d.id);
  const observed = await readEvolution(db, ws, ids, true);
  const records = await readAlignmentRuns(db, ws, ids);
  // Present-day roster information is diagnostic only, never first-pass evidence.
  const people = await rosterForBusiness(
    db,
    ws,
    docs.map((d) => ({ title: '', goals: [], links: new Set<string>(), ...d })),
  );
  const roster = people.docs.flatMap((d) =>
    d.nodes.flatMap((n) =>
      n.actor && n.kind === 'mn.commitment'
        ? [{ workspace: ws, meeting: d.id, key: n.key, actor: n.actor, organization: n.organization }]
        : [],
    ),
  );
  const responsibility = responsibilityStudy(input, { workspace: ws, docs, ...observed, records }, base, {
    ...deliveries,
    roster,
  });
  const versions = await readRelationVersions(db, ws, ids);
  const graph = { ...observed, docs, workspace: ws, runs: input.finished };
  const rows = inspect(graph, versions);
  const questions = await readQuestions(db, ws, ids);
  const grade = { ...input, roots: new Set<string>() };
  const first = freezeStack(grade, [{ name: 'base', rows: base.first }], true);
  const back = freezeStack(grade, [{ name: 'base', rows: base.back }], false);
  const mentions = transcriptMentions(input);
  const projects = new Map<string, Set<string>>();
  const pre = new Set<string>();
  for (const d of docs) {
    const ids = new Set(
      first.refs.filter((r) => r.kind === 'project' && r.meetingId === d.id).map((r) => r.scopeId),
    );
    projects.set(d.id, ids);
    const scope = ids.size === 1 ? first.active.get([...ids][0]) : undefined;
    if (
      !first.kept.has(d.id) &&
      scope &&
      input.finished.has(d.id) &&
      !mentions(d.id, scope) &&
      (!scope.createdAt || scope.createdAt >= d.when)
    )
      pre.add(d.id);
  }
  return {
    responsibility,
    questions: questionHistory(graph, versions, questions, projects),
    total: docs.length,
    edges: rows.length,
    all: summarize(rows),
    delivery: summarize(rows.filter((r) => r.path.end.startsWith('mn.commitment:'))),
    decisions: summarize(rows.filter((r) => r.path.end.startsWith('mn.decision:'))),
    beforeCatalog: pre.size,
    unregistered: summarize(rows.filter((r) => pre.has(r.meeting))),
    first: first.score(first.kept),
    back: back.score(back.kept),
  };
}

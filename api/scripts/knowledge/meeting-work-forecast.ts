import { matchWorksets } from './meeting-work-alignment.js';
import type { BusinessMeeting } from '../../src/modules/meeting-notes/scope/businessScope.js';
import type { ProjectEdge } from '../../src/modules/meeting-notes/scope/projectContinuation.js';
import {
  sourceLocator,
  type readActionAnchors,
} from '../../src/modules/meeting-notes/scope/actionSources.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';

type Doc = BusinessMeeting & { workspace: string; day: string };
type Input = {
  workspace: string;
  docs: Doc[];
  anchors: Awaited<ReturnType<typeof readActionAnchors>>;
  names: string[];
  edges: ProjectEdge[];
  refs: { meetingId: string; scopeId: string; kind: string }[];
  deny: ReadonlySet<string>;
};
type Encode = (xs: string[]) => Promise<number[][][]>;
type Prompt = { 行动: string; 原话: string };
type Judge = (xs: Prompt[]) => Promise<string[]>;
const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s+/g, '');
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const score = (a: number[], b: number[]) => {
  if (!a.length || a.length !== b.length) return -Infinity;
  let result = 0;
  for (let i = 0; i < a.length; i++) result += a[i] * b[i];
  return result;
};
const top = <T>(items: T[], value: (x: T) => number) => {
  const values = items.map(value);
  const best = Math.max(...values);
  return Number.isFinite(best) && values.filter((x) => best - x < 1e-9).length === 1
    ? items[values.indexOf(best)]
    : undefined;
};
function documents(input: Input) {
  if (!input.workspace) throw Error('missing workspace');
  const docs = input.docs
    .filter((d) => d.workspace === input.workspace && d.day && d.when && norm(d.text))
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const names = uniq(input.names.map(norm).filter((t) => t.length >= 2)).sort((a, b) => b.length - a.length);
  const hide = (s: string) => names.reduce((t, n) => t.replaceAll(n, ' '), norm(s)).trim();
  const family = (d: Doc) => families.get(d.id)!;
  const seen = new Set<string>();
  const rows = docs.filter((d) => {
    if (seen.has(family(d))) return false;
    seen.add(family(d));
    return true;
  });
  return { rows, docs, family, hide };
}
type Action = {
  d: Doc;
  kind: string;
  key: string;
  actor?: string;
  text: string;
  turn: number;
  vector: number[];
};
const before = (p: Doc, q: Doc, first: boolean) => p.day < q.day && (!first || p.when < q.when);
async function freeze(rows: Doc[], anchors: Input['anchors'], hide: (s: string) => string, encode: Encode) {
  const groups: Action[][] = [];
  const texts: string[] = [];
  for (const d of rows) {
    const locate = sourceLocator(d.text);
    for (const kind of ['mn.commitment', 'mn.decision']) {
      const group: Action[] = [];
      for (const n of d.nodes) {
        if (n.kind !== kind || !n.key || !n.originalAction || !n.sourceText || !n.quote) continue;
        const proof = locate(
          n.quote,
          anchors
            .filter((a) => a.meeting === d.id && a.workspace === d.workspace && a.key === n.key)
            .flatMap((a) => a.turns),
        );
        const text = hide(n.sourceText),
          quote = hide(n.quote);
        if (
          !proof ||
          !text ||
          !quote ||
          group.some((a) => a.key === n.key || a.text === text || a.turn === proof.turn)
        )
          continue;
        group.push({
          d,
          kind,
          key: n.key,
          text,
          turn: proof.turn,
          actor: kind === 'mn.commitment' ? n.actor : undefined,
          vector: [],
        });
        texts.push(text + '。' + quote);
      }
      if (group.length) groups.push(group);
    }
  }
  const actions = groups.flat();
  const goals = rows.map((d) => hide(d.goals.join('。')));
  const vectors = await encode([...texts, ...goals]);
  if (vectors.length !== texts.length + goals.length) throw Error('wrong number of encodings');
  actions.forEach((a, i) => {
    a.vector = vectors[i][0] ?? [];
  });
  const focus = new Map(rows.map((d, i) => [d, goals[i] ? (vectors[actions.length + i][0] ?? []) : []]));
  function predict(first: boolean) {
    return groups
      .filter((g) => g.length > 1)
      .map((group) => {
        const d = group[0].d;
        const history = actions.filter((a) => a.kind === group[0].kind && before(a.d, d, first));
        const values = group.map((a) => {
          let repeat = -Infinity,
            sameOwner = -Infinity;
          for (const prior of history) {
            const s = score(prior.vector, a.vector);
            repeat = Math.max(s, repeat);
            if (a.actor && prior.actor === a.actor) sameOwner = Math.max(s, sameOwner);
          }
          return { a, repeat, sameOwner };
        });
        return {
          group,
          d,
          early: top(group, (a) => -a.turn),
          focus: top(group, (a) => score(a.vector, focus.get(d)!)),
          repeat: top(values, (x) => x.repeat)?.a,
          sameOwner: top(values, (x) => x.sameOwner)?.a,
        };
      });
  }
  // All rankings are fixed before loading an outcome or a project membership.
  return { first: predict(true), archive: predict(false), actions };
}
type Frozen = Awaited<ReturnType<typeof freeze>>;
const measures = () => ({
  groups: 0,
  random: 0,
  early: 0,
  focus: 0,
  repeat: 0,
  sameOwner: 0,
  focusAvailable: 0,
  repeatAvailable: 0,
  ownerAvailable: 0,
});
const boundary = () => ({ hit: 0, conflict: 0, unknown: 0, ambiguous: 0 });
function collect(predictions: Frozen['first'], targets: Set<Action>, kind: string) {
  const m = measures();
  for (const r of predictions) {
    if (r.group[0].kind !== kind) continue;
    const count = r.group.filter((a) => targets.has(a)).length;
    if (!count || count === r.group.length) continue;
    m.groups++;
    m.random += count / r.group.length;
    if (r.focus) m.focusAvailable++;
    if (r.repeat) m.repeatAvailable++;
    if (r.sameOwner) m.ownerAvailable++;
    for (const k of ['early', 'focus', 'repeat', 'sameOwner'] as const) {
      const pick = r[k];
      if (pick && targets.has(pick)) m[k]++;
    }
  }
  m.random = Number(m.random.toFixed(2));
  return m;
}

export async function studyWork(input: Input, encode: Encode, judge: Judge) {
  const { rows, docs, family, hide } = documents(input);
  const frozen = await freeze(rows, input.anchors, hide, encode);
  const aligned = {
    first: matchWorksets(input.workspace, frozen.actions, true),
    archive: matchWorksets(input.workspace, frozen.actions, false),
  };
  const seen = new Set<string>();
  const links = input.edges.flatMap((e) => {
    if (e.workspaceId !== input.workspace) return [];
    const q = rows.find((d) => d.id === e.meeting);
    const a = frozen.actions.find((t) => t.d.id === e.prior && t.key === e.target);
    const quote = hide(e.quote);
    if (
      !q ||
      !a ||
      !before(a.d, q, false) ||
      !quote ||
      norm(e.quote).length < 6 ||
      !norm(q.text).includes(norm(e.quote))
    )
      return [];
    const progress =
      ['progresses', 'completes'].includes(e.rel) &&
      a.kind === 'mn.commitment' &&
      e.source === 'mn.meeting:' + q.id;
    const decision =
      ['reaffirms', 'based_on'].includes(e.rel) &&
      a.kind === 'mn.decision' &&
      q.nodes.some((n) => n.key === e.source && n.kind === 'mn.decision');
    if (!progress && !decision) return [];
    const key = JSON.stringify([q.id, a.key]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ q, a, quote, rel: e.rel }];
  });
  const cases = links.flatMap(({ q, a, quote, rel }) => {
    // Compete against another task from the same old meeting, never a different
    // kind or a second action also referenced by this follow-up.
    const group = frozen.archive.find((g) => g.group.includes(a))?.group;
    if (!group) return [];
    const other = group.filter((b) => !links.some((x) => x.q === q && x.a === b));
    if (!other.length) return [];
    const foil = other
      .slice()
      .sort((x, y) => score(y.vector, a.vector) - score(x.vector, a.vector) || x.turn - y.turn)[0];
    return [{ q, a, quote, rel, group, foil }];
  });
  const vectors = cases.length ? await encode(cases.map((c) => c.quote)) : [];
  const prompts = cases.flatMap(({ a, foil, quote }) =>
    [a, foil].map((x) => ({ 行动: x.text, 原话: quote })),
  );
  const answers = prompts.length ? await judge(prompts) : [];
  if (answers.length !== prompts.length || vectors.length !== cases.length)
    throw Error('invalid outcome response count');
  const projects = new Map<string, Set<string>>();
  for (const d of docs) {
    const ids = projects.get(family(d)) ?? new Set<string>();
    for (const r of input.refs)
      if (r.kind === 'project' && r.meetingId === d.id && !input.deny.has(d.id + ':' + r.scopeId))
        ids.add(r.scopeId);
    projects.set(family(d), ids);
  }
  function audit(m: ReturnType<typeof boundary>, p: Doc, q: Doc) {
    const s = projects.get(family(p))!,
      t = projects.get(family(q))!;
    if (s.size > 1 || t.size > 1) m.ambiguous++;
    else if (!s.size || !t.size) m.unknown++;
    else if (s.has([...t][0])) m.hit++;
    else m.conflict++;
  }
  function phase(first: boolean) {
    const eligible = links.filter((x) => before(x.a.d, x.q, first));
    const targets = new Set(eligible.map((x) => x.a));
    const after = {
      cases: 0,
      within: 0,
      anywhere: 0,
      source: 0,
      onlyTrue: 0,
      onlyFoil: 0,
      both: 0,
      neither: 0,
      invalid: 0,
      boundary: boundary(),
      verified: boundary(),
      retrieved: boundary(),
    };
    const pairs = new Set<string>(),
      verified = new Set<string>();
    for (const [i, c] of cases.entries()) {
      const { a, q, group } = c;
      if (!before(a.d, q, first)) continue;
      after.cases++;
      const value = (x: Action) => score(x.vector, vectors[i][0] ?? []);
      const winner = top(group, value);
      if (winner === a) after.within++;
      const all = top(
        frozen.actions.filter((x) => x.kind === a.kind && before(x.d, q, first)),
        value,
      );
      if (all?.d === a.d) after.source++;
      if (all === a) after.anywhere++;
      if (all) audit(after.retrieved, all.d, q);
      const actual = answers[i * 2] === 'Y',
        foil = answers[i * 2 + 1] === 'Y';
      if (!['Y', 'N'].includes(answers[i * 2]) || !['Y', 'N'].includes(answers[i * 2 + 1])) after.invalid++;
      else after[actual ? (foil ? 'both' : 'onlyTrue') : foil ? 'onlyFoil' : 'neither']++;
      const id = JSON.stringify([a.d.id, q.id]);
      if (!pairs.has(id)) {
        pairs.add(id);
        audit(after.boundary, a.d, q);
      }
      if (actual && answers[i * 2 + 1] === 'N' && winner === a && !verified.has(id)) {
        verified.add(id);
        audit(after.verified, a.d, q);
      }
    }
    const predictions = first ? frozen.first : frozen.archive;
    const metric = () => ({
      selected: 0,
      recovered: 0,
      withReference: 0,
      project: boundary(),
      recoveredProject: boundary(),
    });
    const alignment = {
      referenced: uniq(eligible.map((e) => e.q)).length,
      single: metric(),
      joint: metric(),
    };
    for (const [q, choice] of first ? aligned.first : aligned.archive) {
      const actual = eligible.filter((e) => e.q === q).map((e) => e.a.d);
      for (const key of ['single', 'joint'] as const) {
        const p = choice[key];
        if (!p) continue;
        const m = alignment[key];
        m.selected++;
        audit(m.project, p, q);
        if (actual.length) m.withReference++;
        if (actual.includes(p)) {
          m.recovered++;
          audit(m.recoveredProject, p, q);
        }
      }
    }
    const relations = { progresses: 0, completes: 0, based_on: 0, reaffirms: 0 };
    for (const e of eligible) relations[e.rel as keyof typeof relations]++;

    return {
      links: eligible.length,
      relations,
      alignment,
      targets: targets.size,
      commitment: collect(predictions, targets, 'mn.commitment'),
      decision: collect(predictions, targets, 'mn.decision'),
      after,
    };
  }
  return {
    meetings: docs.length,
    families: rows.length,
    actions: frozen.actions.length,
    first: phase(true),
    archive: phase(false),
  };
}

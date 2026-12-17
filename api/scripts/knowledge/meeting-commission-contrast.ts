import type { StageEndpoint, StageRelation } from '../../src/modules/content-library/index.js';
import type { LocalEncoder } from '../../src/modules/meeting-notes/scope/businessMemory.js';
import { sourceLocator } from '../../src/modules/meeting-notes/scope/actionSources.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import {
  feedbackBatches,
  type LanguageInput,
} from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export type ContrastInput = LanguageInput & { facts: StageRelation[]; endpoints: StageEndpoint[] };
type Doc = LanguageInput['docs'][number];
type Card = { doc: Doc; family: string; at: string; entities: Set<string>; action: string; fact: string };
type Example = { card: Card; scope: string; manual: boolean };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const unique = <T>(xs: T[]) => [...new Set(xs)];
const shares = (a: Card, b: Card) => [...a.entities].some((key) => b.entities.has(key));
const checked = (t: string | undefined): t is string =>
  !!t && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(t) && Number.isFinite(Date.parse(t));

// No title, generated description or rationale. Keep the action view separate
// from every turn used for a named fact, including when there are multiple names.
function prepare(x: ContrastInput, docs: Doc[], families: Map<string, string>, first: boolean) {
  const facts = new Map(x.facts.filter((f) => f.workspaceId === x.workspace).map((f) => [f.id, f]));
  const cards: Card[] = [];
  for (const d of docs) {
    const runs = x.runs.filter(
      (r) => r.workspace === x.workspace && r.meeting === d.id && (first ? r.first : r.last),
    );
    const r = runs[0];
    if (
      runs.length !== 1 ||
      !r.runId ||
      !checked(d.when) ||
      !checked(r.at) ||
      r.at < d.when ||
      (first && x.finished.get(d.id) !== r.at)
    )
      continue;
    const valid = (at?: string) => checked(at) && at >= d.when && at <= r.at;
    // Removing a comment can renumber every subsequent paragraph. Keep
    // original indices, but exclude hidden or comment-spanning quotations.
    const compact = (s: string) => norm(s).replace(/\s+/g, '');
    const comments = /<!--[\s\S]*?(?:-->|$)/g;
    const hidden = (d.text.match(comments) ?? []).map(compact);
    const visible = hidden.length ? d.text.split(comments).map(compact) : [];
    const locate = sourceLocator(d.text);
    function turn(q: string, points: number[]) {
      const needle = compact(q);
      if (
        hidden.length &&
        (hidden.some((s) => s.includes(needle)) || !visible.some((s) => s.includes(needle)))
      )
        return;
      return locate(q, points)?.turn;
    }
    const acts = x.anchors.flatMap((a) => {
      if (a.workspace !== x.workspace || a.meeting !== d.id || !valid(a.at) || a.eligible === false)
        return [];
      const n = d.nodes.find((n) => n.key === a.key && n.originalAction && n.sourceText && n.quote);
      if (!n?.quote) return [];
      const t = turn(n.quote, a.turns);
      return t ? [{ t, q: norm(n.quote) }] : [];
    });
    if (!acts.length) continue;
    const mentions = x.endpoints.flatMap((e) => {
      if (
        e.workspaceId !== x.workspace ||
        e.meetingId !== d.id ||
        !e.entity ||
        !e.name ||
        !['company', 'organization', 'project'].includes(e.entityType)
      )
        return [];
      const f = facts.get(e.id);
      if (
        !f ||
        f.meetingId !== d.id ||
        !valid(f.createdAt) ||
        f.createdAt !== e.createdAt ||
        f.runId !== r.runId ||
        !f.predicate ||
        !f.object ||
        !f.quote ||
        f.quote !== e.quote ||
        f[e.side] !== e.name
      )
        return [];
      const t = turn(f.quote, f.turns),
        q = norm(f.quote),
        name = norm(e.name);
      if (!t || !name || !q.includes(name) || !Array.isArray(e.turns) || !e.turns.includes(t)) return [];
      return [{ t, q, name, key: JSON.stringify([e.entity, e.entityType, name]) }];
    });
    const names = unique([
      ...mentions.map((m) => m.name),
      ...x.catalog
        .filter(
          (s) =>
            s.workspace === x.workspace &&
            s.kind === 'project' &&
            (!first || (s.createdAt && s.createdAt < d.when)),
        )
        .map((s) => norm(s.name)),
    ])
      .filter(Boolean)
      .sort((a, b) => b.length - a.length || a.localeCompare(b));
    function view(parts: { t: number; q: string }[]) {
      const quotes = unique(parts.sort((a, b) => a.t - b.t || a.q.localeCompare(b.q)).map((p) => p.q));
      return names.reduce((s, n) => s.replaceAll(n, ' '), quotes.join('\n')).trim();
    }
    const independent = acts.filter(
      (a) => !mentions.some((m) => m.t === a.t || m.q.includes(a.q) || a.q.includes(m.q)),
    );
    cards.push({
      doc: d,
      family: families.get(d.id)!,
      at: r.at,
      entities: new Set(mentions.map((m) => m.key)),
      action: view(independent),
      fact: view(mentions),
    });
  }
  return cards;
}

function similarity(a: number[][], b: number[][]) {
  if (!a.length || !b.length) return 0;
  const best = (x: number[][], y: number[][]) =>
    x.reduce((sum, v) => sum + Math.max(...y.map((w) => w.reduce((s, n, i) => s + n * v[i], 0))), 0) /
    x.length;
  return (best(a, b) + best(b, a)) / 2;
}
function winner(pool: Example[], score: (e: Example) => number) {
  const ranked = pool.map((e) => ({ ...e, value: score(e) })).sort((a, b) => b.value - a.value);
  const top = ranked[0];
  if (!top || top.value <= 0 || ranked.some((v) => v.scope !== top.scope && top.value - v.value < 1e-8))
    return;
  return top.scope;
}
const blank = () => ({ hit: 0, conflict: 0, unknown: 0 });
const table = () => ({
  unrestricted: blank(),
  action: blank(),
  fact: blank(),
  combined: blank(),
  agree: blank(),
  contrast: blank(),
});

// An offline counterfactual. Swapping actions is scored with no project
// feedback at all. The labels only identify pairs from different projects.
export async function commissionContrast(
  x: ContrastInput,
  base: Record<'first' | 'back', Proposal[]>,
  reports: ReadonlySet<string>,
  encode: LocalEncoder,
) {
  if (!x.workspace) throw Error('workspace required');
  const docs = x.docs.filter((d) => d.workspace === x.workspace).sort((a, b) => a.id.localeCompare(b.id));
  const families = meetingFamilies(docs, new Map(docs.map((d) => [d.id, d.family ?? d.id])));
  const passes = [true, false].map((first) => prepare(x, docs, families, first));
  const texts = unique(
    passes
      .flat()
      .flatMap((c) => [c.action, c.fact])
      .filter(Boolean),
  ).sort();
  const vectors = texts.length ? await encode(texts) : [];
  if (vectors.length !== texts.length) throw Error('incomplete local encoding');
  const cache = new Map(texts.map((t, i) => [t, vectors[i]]));
  const scores = new Map<string, Map<string, number>>();
  function sim(a: string, b: string) {
    const row = scores.get(a) ?? new Map<string, number>();
    if (!row.has(b)) {
      row.set(b, similarity(cache.get(a) ?? [], cache.get(b) ?? []));
      scores.set(a, row);
    }
    return row.get(b)!;
  }
  function pass(first: boolean, cards: Card[]) {
    const stack = freezeStack(
      { ...x, roots: new Set() },
      [{ name: 'base', rows: first ? base.first : base.back }],
      first,
    );
    const refs = docs.map((d) => stack.refs.filter((t) => t.meetingId === d.id && t.kind === 'project'));
    const batches = feedbackBatches(docs, families, refs);
    const rows = new Map(docs.map((d, i) => [d.id, { refs: refs[i], hours: batches[i] }]));
    const answer = (c: Card) => rows.get(c.doc.id)!.refs;
    const examples = cards.flatMap((card): Example[] => {
      const labels = answer(card);
      if (labels.length !== 1 || !card.action) return [];
      const [label] = labels;
      if (!checked(label.boundAt) || label.boundAt < card.doc.when) return [];
      return [{ card, scope: label.scopeId, manual: !!label.confirmed }];
    });
    const slice = {
      both: 0,
      split: 0,
      referenced: 0,
      withExample: 0,
      withCorrectExample: 0,
      withManualExample: 0,
      withCorrectManual: 0,
    };
    const removed = { eligible: 0, rivals: 0, combined: 0, agree: 0, contrast: 0 };
    const all = table(),
      manual = table(),
      pairs = { matched: 0, swapped: 0, tie: 0, meetings: 0 };
    const targets = cards.filter(
      (c) => !stack.kept.has(c.doc.id) && (first || !reports.has(c.doc.id)) && c.entities.size,
    );
    slice.both = targets.length;
    const split = targets.filter((c) => c.fact && c.action);
    slice.split = split.length;
    for (const c of split) {
      const id = c.doc.id;
      const hours = rows.get(id)!.hours;
      const pool = examples.filter((e) => {
        if (e.card.family === c.family) return false;
        const created = stack.active.get(e.scope)?.createdAt;
        if (first)
          return (
            checked(created) &&
            created < c.doc.when &&
            e.card.at < c.doc.when &&
            answer(e.card)[0].boundAt! < c.doc.when
          );
        return ![...rows.get(e.card.doc.id)!.hours].some((h) => hours.has(h));
      });
      const same = pool.filter((e) => e.card.fact && shares(c, e.card));
      const history = same.filter((e) => e.manual);
      const action = (e: Example) => sim(c.action, e.card.action);
      const fact = (e: Example) => sim(c.fact, e.card.fact);
      const predict = (sources: Example[], eligible: Example[]) => {
        const a = winner(eligible, action),
          b = winner(eligible, fact);
        // Rejection control learned on the allowed history only. A single
        // project cannot demonstrate discrimination from another commission.
        const stronger = eligible.filter((e) => {
          const rivals = eligible.filter(
            (v) => v.scope !== e.scope && v.card.family !== e.card.family && shares(e.card, v.card),
          );
          return (
            rivals.length &&
            rivals.every(
              (v) =>
                action(e) > sim(e.card.action, v.card.action) + 1e-8 &&
                fact(e) > sim(e.card.fact, v.card.fact) + 1e-8,
            )
          );
        });
        const agrees = a && a === b ? a : undefined;
        return {
          unrestricted: winner(sources, action),
          action: a,
          fact: b,
          combined: winner(eligible, (e) => (action(e) + fact(e)) / 2),
          agree: agrees,
          contrast: stronger.some((e) => e.scope === agrees) ? agrees : undefined,
        };
      };
      const every = predict(pool, same),
        trusted = predict(
          pool.filter((e) => e.manual),
          history,
        );
      const expected = answer(c).map((r) => r.scopeId);
      const matches = (e: Example) => expected.includes(e.scope);
      if (expected.length) slice.referenced++;
      if (same.length) slice.withExample++;
      if (same.some(matches)) slice.withCorrectExample++;
      if (history.length) slice.withManualExample++;
      if (history.some(matches)) slice.withCorrectManual++;
      function grade(result: ReturnType<typeof table>, votes: ReturnType<typeof predict>) {
        for (const k of Object.keys(votes) as (keyof typeof votes)[]) {
          const scope = votes[k];
          if (!scope || x.deny.has(id + ':' + scope)) continue;
          result[k][!expected.length ? 'unknown' : expected.includes(scope) ? 'hit' : 'conflict']++;
        }
      }
      grade(all, every);
      grade(manual, trusted);
      // Only here, after freezing and grading, simulate a missing project.
      // None of these counterfactual votes contribute to the preceding results.
      if (expected.length === 1 && same.some(matches)) {
        removed.eligible++;
        const others = same.filter((e) => !matches(e) && !x.deny.has(id + ':' + e.scope));
        if (others.length) {
          removed.rivals++;
          const votes = predict(others, others);
          for (const method of ['combined', 'agree', 'contrast'] as const)
            if (votes[method]) removed[method]++;
        }
      }
    }
    const seen = new Set<string>(),
      involved = new Set<string>();
    for (const [i, a] of split.entries())
      for (const b of split.slice(i + 1)) {
        if (
          a.family === b.family ||
          !shares(a, b) ||
          answer(a).length !== 1 ||
          answer(b).length !== 1 ||
          answer(a)[0].scopeId === answer(b)[0].scopeId
        )
          continue;
        const key = JSON.stringify([a.family, b.family].sort());
        if (seen.has(key)) continue;
        seen.add(key);
        involved.add(a.family);
        involved.add(b.family);
        const delta =
          sim(a.action, a.fact) + sim(b.action, b.fact) - sim(a.action, b.fact) - sim(b.action, a.fact);
        pairs[Math.abs(delta) < 1e-8 ? 'tie' : delta > 0 ? 'matched' : 'swapped']++;
      }
    pairs.meetings = involved.size;
    return { baseline: stack.score(stack.kept), slice, all, manual, pairs, removed };
  }
  return { total: docs.length, first: pass(true, passes[0]), back: pass(false, passes[1]) };
}

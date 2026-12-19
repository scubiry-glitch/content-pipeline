import { focusChoice, focusExamples, focusTest } from './subjectFocus.js';
import { sourceLocator } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { maskedSubjects, type ContextVote, type MaskInput } from './maskedSubjects.js';

export type Statement = {
  workspace: string;
  meeting: string;
  key: string;
  kind: 'decision' | 'commitment' | 'claim';
  turns: number[];
  quote: string;
  at: string;
};
export type Sample = Omit<MaskInput, 'feedback'> & { statements: Statement[] };
type Encode = Parameters<typeof maskedSubjects>[1];
type Proposal =
  | { meeting: string; scope: string }
  | { meeting: string; name: string; kind: 'client' | 'project' };
type Row = {
  meeting: string;
  training: number;
  candidates: Proposal[];
  focus?: Proposal;
  other?: Proposal;
  strong?: Proposal;
  leading?: Proposal;
  active?: Proposal;
  background?: Proposal;
  direct?: Proposal;
  reported?: Proposal;
  repeated?: Proposal;
  agreement?: Proposal;
  stage?: Proposal;
};
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const validDay = (s: string) =>
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const mean = (vs: number[][]) => vs[0].map((_, j) => vs.reduce((sum, v) => sum + v[j], 0) / vs.length);
type Pair = { a: number[]; b: number[] };
function fit(pairs: Pair[]) {
  const a = mean(pairs.map((p) => p.a)),
    b = mean(pairs.map((p) => p.b));
  const w = a.map((x, i) => x - b[i]);
  const middle = a.map((x, i) => (x + b[i]) / 2);
  return (v: number[]) => w.reduce((sum, weight, i) => sum + (v[i] - middle[i]) * weight, 0);
}
async function embeddings(xs: string[], encode: Encode) {
  const out = new Map<string, number[]>();
  for (let i = 0; i < xs.length; i += 256) {
    const batch = xs.slice(i, i + 256);
    const result = await encode(batch);
    if (result.length !== batch.length) throw Error('missing statement vectors');
    result.forEach((vs, j) => {
      if (vs[0]?.length && vs[0].every(Number.isFinite)) out.set(batch[j], vs[0]);
    });
  }
  return out;
}

// Both roles occur in each line. The event stays fixed when the focus moves.
// The first span participates and the second is historical, excluded or hypothetical.
const probes = [
  ['青鸟社委托制作样册，旧版由杉木社出资。', '青鸟社', '杉木社'],
  ['原定向杉木社供货，现改为给青鸟社供货。', '青鸟社', '杉木社'],
  ['青鸟社拿到了本季采购合同，杉木社未中标。', '青鸟社', '杉木社'],
  ['杉木社的展台作为设计参考，由青鸟社承建新展台。', '青鸟社', '杉木社'],
  ['青鸟社周五验收系统，杉木社仅派代表旁听。', '青鸟社', '杉木社'],
  ['先前杉木社拒收，本批由青鸟社签收。', '青鸟社', '杉木社'],
  ['青鸟社负责提交实测报告，杉木社的旧报告只作排版参考。', '青鸟社', '杉木社'],
  ['杉木社暂停服务，青鸟社本月接手检修。', '青鸟社', '杉木社'],
].map(([text, a, b]) => [
  text.replace(a, '□').replace(b, '其他机构'),
  text.replace(b, '□').replace(a, '其他机构'),
]);

// Stage decisions/commitments and factual statements supply a contrast in
// language use. A factual statement never implies a negative Scope label.
export async function stageParticipation(input: Sample, encode: Encode) {
  const { workspace } = input;
  if (!workspace) throw Error('workspace required');
  const docs = input.docs
    .filter((d) => d.workspace === workspace)
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const byId = new Map(docs.map((d) => [d.id, d]));
  const families = meetingFamilies(
    docs.map((d) => ({ ...d, text: d.text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ') })),
    new Map(docs.map((d) => [d.id, d.family ?? d.id])),
  );
  const evidence = docs.map((d) => {
    const locate = sourceLocator(d.text);
    const facts = input.statements.flatMap((r) => {
      if (
        r.workspace !== workspace ||
        r.meeting !== d.id ||
        !r.key ||
        !r.at ||
        !d.when ||
        r.at < d.when ||
        !r.quote ||
        !['decision', 'commitment', 'claim'].includes(r.kind)
      )
        return [];
      if (!locate(r.quote, r.turns)) return [];
      return [{ at: r.at, text: norm(r.quote), action: r.kind !== 'claim' }];
    });
    return { d, facts };
  });
  // No votes from different versions of the same utterance. One class mean per
  // meeting, then one per family so verbose meetings never dominate the fit.
  const snippets = [...new Set(evidence.flatMap((x) => x.facts.map((r) => r.text)))].sort();
  const vectors = await embeddings([...snippets, ...probes.flat()], encode);
  const batches = { first: new Map<string, ContextVote[]>(), back: new Map<string, ContextVote[]>() };
  await maskedSubjects(input, encode, (meeting, first, candidates) => {
    batches[first ? 'first' : 'back'].set(meeting, candidates);
  });
  const examples = [focusTest(), focusTest(true)];
  const contexts = new Map<ContextVote[], ReturnType<typeof focusExamples>>();
  for (const batch of [batches.first, batches.back]) {
    for (const [id, choices] of batch) contexts.set(choices, focusExamples(byId.get(id)!.text, choices));
  }
  const focusVectors = await embeddings(
    [
      ...new Set([
        ...examples.flatMap((c) => Object.values(c).flat(2)),
        ...[...contexts.values()].flatMap((xs) => xs.flatMap((x) => x.pair)),
      ]),
    ],
    encode,
  );
  function focusPair([l, r]: string[]) {
    const a = focusVectors.get(l),
      b = focusVectors.get(r);
    if (!a || !b) throw Error('missing focus vector');
    return { a, b };
  }
  function model(controls: ReturnType<typeof focusTest>) {
    const compare = fit(controls.train.map(focusPair));
    const difference = (pair: string[]) => {
      const { a, b } = focusPair(pair);
      return compare(a) - compare(b);
    };
    const threshold = Math.max(...controls.calibration.map((pair) => Math.abs(difference(pair)))) + 1e-7;
    const focusValidation = {
      pairs: controls.test.length,
      correct: 0,
      tied: 0,
      strong: 0,
      strongCorrect: 0,
      nullPairs: controls.neutral.length,
      falseChoices: controls.neutral.filter((pair) => Math.abs(difference(pair)) > 1e-7).length,
      falseStrong: controls.neutral.filter((pair) => Math.abs(difference(pair)) > threshold).length,
    };
    for (const x of controls.test) {
      const { a, b } = focusPair(x);
      const diff = compare(a) - compare(b);
      if (diff > 1e-7) focusValidation.correct++;
      if (Math.abs(diff) > threshold) focusValidation.strong++;
      if (diff > threshold) focusValidation.strongCorrect++;
      if (Math.abs(diff) <= 1e-7) focusValidation.tied++;
    }
    return { compare, threshold, focusValidation };
  }
  const models = { client: model(examples[0]), project: model(examples[1]) };
  const distinct = (facts: (typeof evidence)[number]['facts']) => {
    const seen = new Map<string, boolean | null>();
    for (const x of facts)
      seen.set(x.text, seen.has(x.text) && seen.get(x.text) !== x.action ? null : x.action);
    const side = (yes: boolean) => [...seen].flatMap(([s, y]) => (y === yes && vectors.has(s) ? [s] : []));
    return { action: side(true), report: side(false) };
  };
  const cache = new Map<string, Pair>();
  function pair(p: ReturnType<typeof distinct>) {
    if (!p.action.length || !p.report.length) return;
    const key = JSON.stringify(p);
    if (!cache.has(key))
      cache.set(key, {
        a: mean(p.action.map((s) => vectors.get(s)!)),
        b: mean(p.report.map((s) => vectors.get(s)!)),
      });
    return cache.get(key)!;
  }
  function pass(first: boolean) {
    const rows: Row[] = [];
    const paired = { total: 0, correct: 0, tied: 0 };
    for (const [meeting, choices] of first ? batches.first : batches.back) {
      const q = byId.get(meeting)!;
      const at = input.runs.get(meeting);
      const own = distinct(
        evidence.find((r) => r.d.id === meeting)!.facts.filter((r) => !first || (!!at && r.at <= at)),
      );
      const past = evidence.filter(
        ({ d }) =>
          families.get(d.id) !== families.get(q.id) &&
          (!first || (d.when < q.when && validDay(q.day) && validDay(d.day) && d.day < q.day)),
      );
      const pairs = training(past, first ? q.when : undefined, new Set([...own.action, ...own.report]));
      const row: Row = { meeting, training: pairs.length, candidates: [] };
      rows.push(row);
      const label = (x: ContextVote): Proposal | undefined => {
        const { scope, name, kind } = x.item;
        return scope
          ? input.deny.has(meeting + ':' + scope)
            ? undefined
            : { meeting, scope }
          : { meeting, name, kind };
      };
      row.candidates = choices.flatMap((x) => label(x) ?? []);
      const selected = focusChoice(contexts.get(choices)!, (s, kind) =>
        models[kind].compare(focusVectors.get(s)!),
      );
      if (selected && label(selected.winner) && label(selected.other)) {
        row.focus = label(selected.winner);
        if (selected.margin > models[selected.winner.item.kind].threshold) row.strong = row.focus;
        row.other = label(selected.other);
        row.leading = label(selected.first);
      }
      const named = (texts: string[]) => choices.filter((x) => texts.some((t) => t.includes(x.name)));
      const positive = named(own.action),
        negative = named(own.report);
      if (positive.length === 1) row.direct = label(positive[0]);
      if (negative.length === 1) row.reported = label(negative[0]);
      if (pairs.length < 2) continue;
      const predict = fit(pairs);
      const test = pair(own);
      if (test) {
        paired.total++;
        const delta = predict(test.a) - predict(test.b);
        if (delta > 1e-7) paired.correct++;
        if (Math.abs(delta) <= 1e-7) paired.tied++;
      }
      const order = choices.map((x) => ({ x, score: predict(x.vector) })).sort((a, b) => b.score - a.score);
      const [best, next] = order;
      const worst = order.at(-1),
        prior = order.at(-2);
      if (worst && worst.score < -1e-7 && (!prior || prior.score - worst.score > 1e-7))
        row.background = label(worst.x);
      if (!best || best.score <= 1e-7 || (next && best.score - next.score <= 1e-7)) continue;
      row.active = label(best.x);
      if (best.x.mentions > 1) row.repeated = row.active;
      if (best.x.item.stage) row.stage = row.active;
      if (positive.length === 1 && positive[0] === best.x) row.agreement = row.active;
    }
    return { rows, paired };
  }
  function training(pool: typeof evidence, cutoff?: string, seen = new Set<string>()) {
    const groups = new Map<string, Pair[]>();
    for (const { d, facts } of pool) {
      const p = distinct(facts.filter((x) => (!cutoff || x.at < cutoff) && !seen.has(x.text)));
      const entry = pair(p);
      if (!entry) continue;
      for (const t of [...p.action, ...p.report]) seen.add(t);
      const key = families.get(d.id)!;
      groups.set(key, [...(groups.get(key) ?? []), entry]);
    }
    return [...groups.values()].map((g) =>
      g.length === 1 ? g[0] : { a: mean(g.map((x) => x.a)), b: mean(g.map((x) => x.b)) },
    );
  }
  const control = training(evidence);
  const focus = { pairs: 0, correct: 0, tied: 0 };
  if (control.length >= 2) {
    const score = fit(control);
    for (const [x, y] of probes) {
      const a = vectors.get(x),
        b = vectors.get(y);
      if (!a || !b) continue;
      focus.pairs++;
      const delta = score(a) - score(b);
      if (delta > 1e-7) focus.correct++;
      if (Math.abs(delta) <= 1e-7) focus.tied++;
    }
  }
  return {
    first: pass(true),
    back: pass(false),
    focus,
    focusTest: models.client.focusValidation,
    projectTest: models.project.focusValidation,
  };
}

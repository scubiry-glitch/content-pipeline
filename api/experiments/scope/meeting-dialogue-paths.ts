import { completeStage3 } from '../../src/modules/meeting-notes/runs/staged/stageCompletion.js';
import {
  evolutionFamilies,
  type EvolutionInput,
} from '../../scripts/knowledge/scope/evolutionGraph.js';
import { storyLogic } from '../../scripts/knowledge/scope/storyLogic.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

type RecordRow = {
  workspace: string;
  meeting: string;
  first: boolean;
  last: boolean;
  at: string;
  analysis: unknown;
};
export type DialogueInput = EvolutionInput &
  Pick<Parameters<typeof freezeStack>[0], 'catalog' | 'deny' | 'refs'> & { records: RecordRow[] };
type Pair = { kind: 'exchange' | 'revision' | 'question'; left: string; right: string };
type Encoder = (xs: string[]) => Promise<number[][][]>;

// Select successful runs before examining the surviving analysis. Stage 5 can
// inherit a previous branch on failure, so require all four branches to succeed.
export async function readDialogue(db: SuggestDb, ws: string, ids: string[]): Promise<RecordRow[]> {
  if (!ws || !ids.length) return [];
  const { rows } = await db.query(
    `WITH runs AS (
 SELECT a.id AS meeting,r.workspace_id::text AS workspace,r.id::text AS run,r.finished_at,
 row_number() OVER(PARTITION BY a.id ORDER BY r.finished_at,r.id)=1 AS first,
 row_number() OVER(PARTITION BY a.id ORDER BY r.finished_at DESC,r.id DESC)=1 AS last,
 r.metadata->'staged' AS staged,a.metadata->'analysis' AS analysis
 FROM mn_runs r JOIN assets a ON a.workspace_id=$1 AND a.id=r.scope_id::text
 WHERE r.workspace_id=$1 AND a.id=ANY($2::text[]) AND r.scope_kind='meeting' AND r.module='mn'
 AND r.state='succeeded' AND r.finished_at>=a.created_at
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true')
 SELECT workspace,meeting,first,last,analysis,
 to_char(finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM runs WHERE (first OR last) AND analysis#>>'{_generated,runId}'=run
 AND analysis#>>'{_generated,by}'='staged'
 AND ${completeStage3('staged')}
 AND staged#>>'{stage5,analysis}'='written'
 AND staged#>>'{stage3,error}' IS NULL AND staged#>>'{stage5,error}' IS NULL`,
    [ws, ids],
  );
  return rows;
}

const object = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
const entries = (x: unknown) => (Array.isArray(x) ? x.map(object) : []);
const clean = (s: unknown) => (typeof s === 'string' ? s.normalize('NFKC').trim() : '');

// Do not add speaker metadata or the model's choice of related meetings.
// A statement and its response need not agree. Neither proves a causal claim.
export function dialoguePairs(value: unknown) {
  const data = object(value);
  const pairs = new Map<string, Pair>();
  function add(kind: Pair['kind'], a: unknown, b: unknown) {
    const left = clean(a),
      right = clean(b);
    if (left.length < 2 || right.length < 2 || left === right || Math.max(left.length, right.length) > 600)
      return;
    pairs.set(JSON.stringify([kind, left, right]), { kind, left, right });
  }
  for (const c of entries(data.crossView))
    for (const r of entries(c.responses)) add('exchange', c.claim, r.text);
  for (const c of entries(data.newCognition)) add('revision', c.before, c.after);
  const q = object(object(data.summary).scqa);
  add('question', q.question, q.answer);
  return [...pairs.values()];
}
type Vector = number[];
function unit(rows: Vector[], size: number) {
  if (!size || !rows.length || rows.some((v) => v.length !== size || !v.every(Number.isFinite)))
    throw Error('invalid vectors');
  const sum = rows[0].map((_, i) => rows.reduce((s, r) => s + r[i], 0));
  const n = Math.hypot(...sum);
  if (!Number.isFinite(n) || n === 0) throw Error('empty vector');
  return sum.map((x) => x / n);
}
const similarity = (a: Vector, b: Vector) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
type Encoded = { length: number; kind: Pair['kind']; left: Vector; right: Vector };
const methods = [
  'body',
  'parallel',
  'reversed',
  'flat',
  'forward',
  'backward',
  'change',
  'combined',
] as const;
type Method = (typeof methods)[number] | 'fallback';
// Never take the two maxima from two unrelated claims. Reversing just
// one pair keeps words and speakers fixed while changing their order.
function compare(a: Encoded[], b: Encoded[], body: number) {
  const score = {
    body,
    parallel: 0,
    reversed: 0,
    flat: 0,
    forward: 0,
    backward: 0,
    change: 0,
    combined: 0,
    fallback: body,
  };
  for (const x of a)
    for (const y of b) {
      if (x.kind !== y.kind) continue;
      const ll = similarity(x.left, y.left),
        rr = similarity(x.right, y.right);
      const lr = similarity(x.left, y.right),
        rl = similarity(x.right, y.left);
      // Cosine of (reply - claim) in both meetings cancels the shared topic.
      const n = x.length * y.length;
      if (n > 1e-9) score.change = Math.max(score.change, (ll + rr - lr - rl) / n);
      score.parallel = Math.max(score.parallel, (ll + rr) / 2);
      score.reversed = Math.max(score.reversed, (lr + rl) / 2);
      score.flat = Math.max(score.flat, (ll + rr + lr + rl) / 4);
      score.forward = Math.max(score.forward, lr);
      score.backward = Math.max(score.backward, rl);
    }
  if (score.parallel > 0 && body > 0) score.combined = (score.parallel + body) / 2;
  score.fallback = score.combined || body;
  return score;
}
type Source = {
  id: string;
  family: string;
  when: string;
  day: string;
  at: string;
  first: boolean;
  last: boolean;
  text: string;
  raw: Pair[];
  pairs: Encoded[];
  body: Vector;
};
type Candidate = { d: Source; score: ReturnType<typeof compare> };
function rank(candidates: Candidate[], method: Method) {
  const best = new Map<string, Candidate>();
  for (const r of candidates) {
    const prev = best.get(r.d.family);
    if (r.score[method] > 0 && (!prev || r.score[method] > prev.score[method])) best.set(r.d.family, r);
  }
  return [...best.values()].sort((a, b) => b.score[method] - a.score[method]);
}
// Pair and body cosines are on different scales. Leave the positions of
// body-only families fixed and rerank just the remaining slots. Return
// the worst rank for ties in either ranking, never resolve ties by id.
export function slottedRank(body: Map<string, number>, paired: Map<string, number>, target: string) {
  const b = body.get(target),
    p = paired.get(target);
  if (b === undefined) return Infinity;
  let value = b;
  if (p !== undefined) {
    const slots = [...body]
      .filter(([k]) => paired.has(k))
      .map(([, x]) => x)
      .sort((a, b) => b - a);
    const rank = [...paired].filter(([k, x]) => body.has(k) && x >= p - 1e-9).length;
    value = slots[rank - 1];
  }
  return [...body.values()].filter((x) => x >= value - 1e-9).length;
}
const validDate = (day: string) =>
  Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
export async function dialogueStudy(
  input: DialogueInput,
  base: Record<'first' | 'back', Proposal[]>,
  encode: Encoder,
) {
  const { workspace } = input;
  if (!workspace) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === workspace);
  if (new Set(docs.map((d) => d.id)).size !== docs.length) throw Error('duplicate meeting');
  const families = evolutionFamilies(docs);
  const catalog = input.catalog.filter((s) => s.workspace === workspace && s.status === 'active');
  const raw = docs.flatMap((d) => {
    const rows = input.records.filter((r) => r.workspace === workspace && r.meeting === d.id);
    const text = d.text.replace(/<!--[\s\S]*?-->/g, ' ').trim();
    if (!d.when || !text) return [];
    const source = { id: d.id, family: families.get(d.id)!, when: d.when, day: d.day, text };
    const kept = rows.flatMap((r) => {
      if (!r.at || r.at < d.when) return [];
      const first = r.first && rows.filter((x) => x.first).length === 1;
      const last = r.last && rows.filter((x) => x.last).length === 1;
      const pairs = dialoguePairs(r.analysis);
      if ((!first && !last) || !pairs.length) return [];
      return [{ ...source, at: r.at, first, last, pairs }];
    });
    // Include unpaired meetings only in the all-source retrieval control.
    if (!kept.some((x) => x.last)) kept.push({ ...source, at: d.when, first: false, last: false, pairs: [] });
    return kept;
  });
  const texts = [...new Set(raw.flatMap((r) => [r.text, ...r.pairs.flatMap((p) => [p.left, p.right])]))];
  const vectors = texts.length ? await encode(texts) : [];
  if (vectors.length !== texts.length) throw Error('incomplete dialogue encoding');
  const byText = new Map(texts.map((s, i) => [s, unit(vectors[i], vectors[0]?.[0]?.length)]));
  const sources: Source[] = raw.map((d) => ({
    ...d,
    body: byText.get(d.text)!,
    raw: d.pairs,
    pairs: d.pairs.map((p) => {
      const left = byText.get(p.left)!,
        right = byText.get(p.right)!;
      const length = Math.sqrt(Math.max(0, 2 - 2 * similarity(left, right)));
      return { kind: p.kind, left, right, length };
    }),
  }));
  const matrix = sources.map((a) =>
    sources.map((b) =>
      a.family === b.family ? null : compare(a.pairs, b.pairs, similarity(a.body, b.body)),
    ),
  );
  // Reference edges are used only to grade retrospective retrieval, never as queries.
  const logic = storyLogic(input);
  const direct = logic.direct.filter((p) => p.relations[0] !== 'reuses');
  const after = new Set(logic.afterDissent.map((p) => p.ids[0]));
  const forks = new Set(logic.forks.flatMap((g) => g.edges));
  function recall(paths: typeof direct, full = false) {
    const include = (d: Source) => d.last || (full && !d.first);
    const measures: readonly Method[] = full ? ['body', 'fallback'] : methods;
    const totals = Object.fromEntries(measures.map((k) => [k, { one: 0, five: 0 }]));
    if (full) totals.slots = { one: 0, five: 0 };
    let eligible = 0;
    for (const path of paths) {
      const i = sources.findIndex((d) => include(d) && d.id === path.meeting);
      const family = families.get(path.prior);
      if (i < 0 || !family) continue;
      const options = sources.flatMap((d, j) => {
        const score = matrix[i][j];
        if (!score || !include(d) || !validDate(d.day) || d.day >= sources[i].day) return [];
        return [{ d, score }];
      });
      if (!options.some((o) => o.d.family === family)) continue;
      eligible++;
      if (full) {
        const scores = (key: Method) => new Map(rank(options, key).map((r) => [r.d.family, r.score[key]]));
        const n = slottedRank(scores('body'), scores('combined'), family);
        if (n === 1) totals.slots.one++;
        if (n <= 5) totals.slots.five++;
      }
      for (const k of measures) {
        const order = rank(options, k);
        const target = order.find((o) => o.d.family === family);
        if (!target) continue;
        const n = order.filter((o) => o.score[k] >= target.score[k] - 1e-9).length;
        if (n === 1) totals[k].one++;
        if (n <= 5) totals[k].five++;
      }
    }
    return { n: paths.length, eligible, totals };
  }
  function pass(first: boolean) {
    const mode = first ? 'first' : 'back';
    const active = (d: Source) => (first ? d.first : d.last);
    const plans = new Map<string, Proposal[]>();
    const push = (method: string, meeting: string, scope: string) =>
      plans.set(method, [...(plans.get(method) ?? []), { meeting, scope }]);
    const earlier = (d: Source, t: Source) => !first || (d.when < t.when && d.at < t.when);
    const visible = (s: (typeof catalog)[number], t: Source) =>
      !first || (!!s.createdAt && s.createdAt < t.when);
    for (const [i, t] of sources.entries()) {
      if (!active(t)) continue;
      const options: Candidate[] = sources.flatMap((d, j) => {
        const score = matrix[i][j];
        if (!score || !active(d) || !earlier(d, t)) return [];
        return [{ d, score }];
      });
      // Freeze best family without labels. Neither a missing reference nor
      // a rejected choice is an invitation to try a lower-ranked source.
      function choose(k: Method) {
        const [a, b] = rank(options, k);
        if (!a || (b && a.score[k] - b.score[k] < 1e-9)) return;
        return a;
      }
      const best = choose('parallel'),
        body = choose('body');
      const ids = (c: Candidate) => {
        const meetings = new Set(options.filter((o) => o.d.family === c.d.family).map((o) => o.d.id));
        const known = input.refs.filter(
          (r) =>
            meetings.has(r.meetingId) &&
            r.kind === 'project' &&
            (!first || (!!r.boundAt && r.boundAt < t.when)),
        );
        // A sibling with no current analysis may veto, never add a vote.
        const siblings = new Set(
          docs
            .filter((d) => families.get(d.id) === c.d.family && (!first || (d.when && d.when < t.when)))
            .map((d) => d.id),
        );
        const other = input.refs.filter(
          (r) =>
            r.kind === 'project' &&
            siblings.has(r.meetingId) &&
            (!first || (!!r.boundAt && r.boundAt < t.when)),
        );
        if (!known.length) return;
        const projects = new Set(other.map((r) => r.scopeId));
        if (projects.size !== 1 || known.some((r) => input.deny.has(r.meetingId + ':' + r.scopeId))) return;
        const s = catalog.find((s) => s.kind === 'project' && projects.has(s.id));
        if (
          !s ||
          !visible(s, t) ||
          input.deny.has(t.id + ':' + s.id) ||
          [...siblings].some((id) => input.deny.has(id + ':' + s.id))
        )
          return;
        return s.id;
      };
      for (const k of methods) {
        const c = choose(k);
        if (!c) continue;
        const scope = ids(c);
        if (scope) push(k, t.id, scope);
      }
      if (best) {
        const p = ids(best);
        if (p && best.score.parallel > best.score.reversed + 1e-9) {
          push('guarded', t.id, p);
          if (body && ids(body) === p) push('agreed', t.id, p);
          if (body && ids(body) === p && body.d.family !== best.d.family) push('independent', t.id, p);
        }
      }
      // Explicitly named in a discussion as well as the transcript. No
      // positive historical binding is required to nominate a party.
      for (const s of catalog) {
        if (s.kind !== 'client' || s.name.length < 2 || !visible(s, t) || !t.text.includes(s.name)) continue;
        const has = (p: Pair) => [p.left, p.right].some((text) => text.includes(s.name));
        const kinds = new Set(t.raw.filter(has).map((p) => p.kind));
        if (kinds.size) push('named', t.id, s.id);
        if (kinds.size >= 2) push('multi', t.id, s.id);
        if (best && kinds.size && best.d.text.includes(s.name) && best.d.raw.some(has))
          push('repeated', t.id, s.id);
      }
    }
    function score(k: string) {
      const f = freezeStack(
        { ...input, roots: new Set<string>() },
        [
          { name: 'base', rows: base[mode] },
          { name: k, rows: plans.get(k) ?? [] },
        ],
        first,
      );
      return { gain: f.score(f.frozen[1].gain), alone: f.score(f.admitted[1]), total: f.score(f.kept) };
    }
    return {
      available: sources.filter(active).length,
      body: score('body'),
      change: score('change'),
      combined: score('combined'),
      parallel: score('parallel'),
      reversed: score('reversed'),
      flat: score('flat'),
      forward: score('forward'),
      backward: score('backward'),
      guarded: score('guarded'),
      agreed: score('agreed'),
      independent: score('independent'),
      named: score('named'),
      multi: score('multi'),
      repeated: score('repeated'),
    };
  }
  return {
    total: docs.length,
    first: pass(true),
    back: pass(false),
    full: recall(direct, true),
    fullForks: recall(
      direct.filter((p) => forks.has(p.ids[0])),
      true,
    ),
    fullDissent: recall(
      direct.filter((p) => after.has(p.ids[0])),
      true,
    ),
    recall: recall(direct),
    forks: recall(direct.filter((p) => forks.has(p.ids[0]))),
    afterDissent: recall(direct.filter((p) => after.has(p.ids[0]))),
  };
}

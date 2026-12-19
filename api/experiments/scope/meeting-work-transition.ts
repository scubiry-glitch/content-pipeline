import { prepareSnapshots, type SnapshotInput } from './meeting-snapshot-work.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

type Encode = (texts: string[]) => Promise<number[][][]>;
type Sample = ReturnType<typeof prepareSnapshots>[number];
const valid = (s: string) =>
  !!s && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

// Encode excerpts from the visible transcript, not the summaries. A clause
// matching both fields cannot be an independent witness for either.
function excerpts({ mask, body, action, claim }: Sample) {
  const groups = [new Set<string>(), new Set<string>()];
  for (const raw of body.split(/[。!?;\n]/)) {
    if (!raw.trim()) continue;
    const text = mask.reduce((s, name) => s.replaceAll(name, ' '), raw).trim();
    let a = false,
      b = false;
    for (let i = 0; i + 4 <= text.length; i++) {
      const k = text.slice(i, i + 4);
      a ||= action.has(k);
      b ||= claim.has(k);
      if (a && b) break;
    }
    if (a !== b) groups[a ? 0 : 1].add(text);
  }
  return groups.map((xs) => [...xs].join('。').slice(0, 16000));
}

function mean(rows: number[][]) {
  const vector = new Float64Array(rows[0]?.length ?? 0);
  for (const row of rows) {
    if (row.length !== vector.length) throw Error('inconsistent embedding shape');
    for (let i = 0; i < row.length; i++) vector[i] += row[i];
  }
  const length = Math.hypot(...vector);
  return length && Number.isFinite(length) ? vector.map((v) => v / length) : undefined;
}
function dot(a: Float64Array, b: Float64Array) {
  if (a.length !== b.length) throw Error('inconsistent embedding shape');
  let score = 0;
  for (let i = 0; i < a.length; i++) score += a[i] * b[i];
  return score;
}
type Point = { s: Sample; action: Float64Array; claim: Float64Array };
function orders(x: Point, points: Point[], first: boolean) {
  const candidates = points.flatMap((y) => {
    const { d, family, r } = y.s;
    if (
      !family ||
      family === x.s.family ||
      d.day === x.s.d.day ||
      (first && (d.day >= x.s.d.day || r.at >= x.s.d.when))
    )
      return [];
    const [old, next] = d.day < x.s.d.day ? [y, x] : [x, y];
    const progress = dot(old.action, next.claim);
    const context = dot(old.claim, next.action);
    const parallel = Math.min(dot(x.action, y.action), dot(x.claim, y.claim));
    return [{ family, source: y.s, y, progress, context, parallel, cross: Math.min(progress, context) }];
  });
  function rank(key: 'cross' | 'progress' | 'context' | 'parallel', count = 1) {
    const sorted = candidates.filter((p) => p[key] > 0).sort((a, b) => b[key] - a[key]);
    const seen = new Map<string, (typeof sorted)[number]>();
    for (const p of sorted) if (!seen.has(p.family)) seen.set(p.family, p);
    const distinct = [...seen.values()];
    if (distinct.length < count || distinct[count - 1][key] === distinct[count]?.[key]) return [];
    const top = distinct.slice(0, count);
    if (top.some((p) => sorted.some((q) => p !== q && p.family === q.family && p[key] === q[key]))) return [];
    return top.map((p) => p.source);
  }
  const progress = rank('progress'),
    context = rank('context'),
    cross = rank('cross'),
    parallel = rank('parallel');
  const agree = progress[0] === context[0] ? progress : [];
  // Challenge the winner with the same pool available to the target.
  // The target's family is already outside the pool. Require a real rival.
  const winner = candidates.find((p) => p.source === cross[0]);
  const rivals = winner
    ? candidates.filter((p) => p.family !== winner.family && p.source.d.day !== winner.source.d.day)
    : [];
  let reciprocal = false,
    exclusive = false;
  if (winner && rivals.length) {
    const y = winner.y;
    const forward = dot(y.action, x.claim),
      reverse = dot(y.claim, x.action);
    const alternatives = rivals.map(({ y: z }) => [dot(y.action, z.claim), dot(y.claim, z.action)]);
    reciprocal = alternatives.every(([a, b]) => Math.min(a, b) < winner.cross);
    exclusive = agree[0] === winner.source && alternatives.every(([a, b]) => a < forward && b < reverse);
  }
  return {
    target: x.s,
    reciprocal: reciprocal ? cross : [],
    specific: exclusive ? cross : [],
    progress,
    context,
    cross,
    parallel,
    agree,
    two: rank('cross', 2),
    both: cross[0] === parallel[0] ? cross : [],
  };
}

function evaluate(input: SnapshotInput, points: Point[], first: boolean) {
  const grade = { ...input, roots: new Set<string>() };
  const baseline = { name: 'baseline', rows: input.base[first ? 'first' : 'back'] };
  const base = freezeStack(grade, [baseline], first);
  const picked = points.map((x) => orders(x, points, first));
  const refs = new Map<string, SnapshotInput['refs']>();
  for (const r of input.refs)
    if (base.active.get(r.scopeId)?.kind === r.kind) {
      const bucket = refs.get(r.meetingId) ?? [];
      bucket.push(r);
      refs.set(r.meetingId, bucket);
    }
  const denied = (id: string, scope: string) => input.deny.has(id + ':' + scope);
  const change = { comparable: 0, changed: 0, corrected: 0, broken: 0, bothWrong: 0 };
  const availability = { covered: 0, timely: 0, label: 0, directory: 0, both: 0 };
  const single = (id: string) => {
    const ps = (refs.get(id) ?? []).filter((r) => r.kind === 'project');
    return ps.length === 1 && !denied(id, ps[0].scopeId) ? ps[0] : undefined;
  };
  // The order is frozen. Audit the two routes on identical targets and
  // separate an unavailable binding from an as-yet unnamed project.
  for (const { target, parallel, cross } of picked) {
    if (!cross.length) continue;
    const d = target.d;
    const actual = single(d.id),
      via = single(cross[0].d.id);
    if (!actual || !via) continue;
    if (actual.scopeId === via.scopeId) {
      const created = base.active.get(via.scopeId)?.createdAt;
      const directory = first && (!created || created >= d.when);
      const label = !via.boundAt || via.boundAt < cross[0].d.when || (first && via.boundAt >= d.when);
      if (base.kept.has(d.id)) availability.covered++;
      else if (directory && label) availability.both++;
      else if (directory) availability.directory++;
      else if (label) availability.label++;
      else availability.timely++;
    }
    const prior = parallel.length && single(parallel[0].d.id);
    if (!prior) continue;
    change.comparable++;
    if (prior.scopeId === via.scopeId) continue;
    change.changed++;
    if (actual.scopeId === via.scopeId) change.corrected++;
    else if (actual.scopeId === prior.scopeId) change.broken++;
    else change.bothWrong++;
  }
  function compare(method: Exclude<keyof (typeof picked)[number], 'target'>) {
    const pairs = { same: 0, different: 0, missing: 0, ambiguous: 0, excluded: 0 };
    const rows: Proposal[] = [];
    let late = 0,
      selected = 0;
    for (const p of picked) {
      const sources = p[method];
      if (!sources.length) continue;
      selected++;
      const t = p.target.d;
      // Grade the selected relationships even when the former binding is
      // unavailable. Never feed these comparisons into the label selection.
      for (const source of sources) {
        const project = [source.d, t].map((d) => (refs.get(d.id) ?? []).filter((r) => r.kind === 'project'));
        if (project.flat().some((r) => denied(r.meetingId, r.scopeId))) pairs.excluded++;
        else if (project.some((xs) => xs.length > 1)) pairs.ambiguous++;
        else if (project.some((xs) => !xs.length)) pairs.missing++;
        else if (project[0][0].scopeId === project[1][0].scopeId) pairs.same++;
        else pairs.different++;
      }
      for (const kind of ['project', 'client'] as const) {
        const eligible = sources.map(({ d }) =>
          (refs.get(d.id) ?? []).filter((r) => r.kind === kind && r.boundAt && r.boundAt >= d.when),
        );
        if (
          kind === 'project' &&
          first &&
          eligible.every((xs) => xs.length) &&
          eligible.some((xs) => xs.every((r) => r.boundAt! >= t.when))
        )
          late++;
        const timely = eligible.map((xs) => xs.filter((r) => !first || r.boundAt! < t.when));
        if (
          timely.some(
            (xs) =>
              !xs.length ||
              xs.some((r) => denied(r.meetingId, r.scopeId)) ||
              (kind === 'project' && xs.length !== 1),
          )
        )
          continue;
        const common = timely[0].filter((r) => timely.every((xs) => xs.some((s) => s.scopeId === r.scopeId)));
        if (common.length !== 1 || denied(t.id, common[0].scopeId)) continue;
        if (
          kind === 'client' &&
          input.catalog.some(
            (s) =>
              s.workspace === input.workspace &&
              s.parentId === common[0].scopeId &&
              (!first || (!!s.createdAt && s.createdAt < t.when)),
          )
        )
          continue;
        rows.push({ meeting: t.id, scope: common[0].scopeId });
      }
    }
    const f = freezeStack(grade, [baseline, { name: method, rows }], first);
    const extra = f.score(f.frozen[1].gain);
    return {
      selected,
      pairs,
      late,
      covered: f.kept.size,
      project: extra.project,
      client: extra.client,
      risk: extra.risk,
      verified: extra.verified,
    };
  }
  return {
    available: points.length,
    availability,
    change,
    baseline: base.score(base.kept),
    reciprocal: compare('reciprocal'),
    specific: compare('specific'),
    parallel: compare('parallel'),
    progress: compare('progress'),
    context: compare('context'),
    cross: compare('cross'),
    agree: compare('agree'),
    both: compare('both'),
    two: compare('two'),
  };
}

export async function transitionStudy(input: SnapshotInput, encode: Encode) {
  if (!input.workspace) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === input.workspace);
  if (new Set(docs.map((d) => d.id)).size !== docs.length) throw Error('duplicate meeting');
  const index = new Map<string, number>();
  function slot(s: string) {
    if (!index.has(s)) index.set(s, index.size);
    return index.get(s)!;
  }
  function collect(first: boolean) {
    return prepareSnapshots(input, first).flatMap((s) => {
      if (!s.d.id || !valid(s.d.day) || !s.action.size || !s.claim.size) return [];
      const [a, c] = excerpts(s);
      return a && c ? [{ s, a: slot(a), c: slot(c) }] : [];
    });
  }
  const first = collect(true),
    back = collect(false);
  const vectors = index.size ? (await encode([...index.keys()])).map(mean) : [];
  if (vectors.length !== index.size) throw Error('incomplete embeddings');
  function points(rows: typeof first) {
    return rows.flatMap(({ s, a, c }) => {
      const action = vectors[a],
        claim = vectors[c];
      return action && claim ? [{ s, action, claim }] : [];
    });
  }
  return {
    total: docs.length,
    first: evaluate(input, points(first), true),
    back: evaluate(input, points(back), false),
  };
}

import { feedbackBatches, subjectsOf, type LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';
import { kernel, fragments, stageQuery } from '../../../src/modules/meeting-notes/scope/projectResidual.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';

const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const day = (s: string) =>
  !!s && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
type Example = { j: number; p: number };
type Matrix = number[][];
const BODY = 8,
  WORK = 12,
  ACTOR = 15;

// Demean within each choice set. This is equivalent to least squares over
// every pair of projects in that meeting, without materialising all pairs.
// The shared coefficients learn how to use examples, never a project ID.
function learner() {
  const A = Array.from({ length: ACTOR }, (_, i) =>
    Array.from({ length: ACTOR }, (_, j): number => (i === j ? 1 : 0)),
  );
  const rhs = new Float64Array(ACTOR);
  function learn(rows: Matrix, correct: number) {
    const means = new Float64Array(ACTOR);
    for (const r of rows) for (let i = 0; i < ACTOR; i++) means[i] += r[i] / rows.length;
    for (let i = 0; i < ACTOR; i++) rhs[i] += rows[correct][i] - means[i];
    for (const r of rows) {
      for (let i = 0; i < ACTOR; i++) {
        const v = r[i] - means[i];
        if (v) for (let j = 0; j <= i; j++) A[i][j] += v * (r[j] - means[j]);
      }
    }
  }
  // The regularised normal matrix is positive definite. Its leading
  // submatrices fit the body and Stage ablations on exactly the same rows.
  function score(rows: Matrix, n: number) {
    const weights = rhs.slice(0, n);
    const m = A.slice(0, n).map((r, i) => r.slice(0, n).map((x, j) => (j > i ? A[j][i] : x)));
    for (let i = 0; i < n; i++) {
      const diag = m[i][i];
      for (let j = i; j < n; j++) m[i][j] /= diag;
      weights[i] /= diag;
      for (let k = 0; k < n; k++)
        if (k !== i) {
          const z = m[k][i];
          weights[k] -= z * weights[i];
          for (let j = i; j < n; j++) m[k][j] -= z * m[i][j];
        }
    }
    return rows.map((r) => {
      let value = 0;
      for (let j = 0; j < n; j++) value += r[j] * weights[j];
      return value;
    });
  }
  return { learn, score };
}

export function projectRecall(x: LanguageInput) {
  const ws = x.workspace;
  if (!ws) throw Error('workspace required');
  const docs = x.docs
    .filter((d) => d.workspace === ws && d.id && d.when)
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  if (new Set(docs.map((d) => d.id)).size !== docs.length) throw Error('duplicate meeting');
  const texts = docs.map((d) => norm(d.text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')));
  const family = meetingFamilies(
    docs.map((d, i) => ({ id: d.id, text: texts[i] })),
    new Map(docs.map((d) => [d.id, d.family ?? d.id])),
  );
  const groups = new Map<string, number[]>();
  const labels = docs.map((d, i) => {
    const key = family.get(d.id)!;
    const list = groups.get(key) ?? [];
    list.push(i);
    groups.set(key, list);
    return x.refs.filter((r) => r.meetingId === d.id && r.kind === 'project');
  });
  const hours = feedbackBatches(docs, family, labels);
  const projects = x.catalog
    .filter((s) => s.workspace === ws && s.status === 'active' && s.kind === 'project')
    .sort((a, b) => a.id.localeCompare(b.id));
  const space = kernel(texts);
  const similarity = docs.map((_, i) => space.row(i));
  const terms = projects.map((s) => fragments(s.name));
  const nameScores = (text: string) =>
    terms.map(
      (words) =>
        words.reduce((sum, k) => sum + Math.log(text.split(k).length), 0) / Math.sqrt(words.length || 1),
    );
  const directory = texts.map(nameScores);
  const exact = texts.map((t) => projects.map((p) => Number(!!p.name && t.includes(norm(p.name)))));
  const cache = new Map<boolean, ReturnType<typeof prepare>>();
  function prepare(first: boolean) {
    return docs.map((d) => {
      const at = x.finished.get(d.id);
      const raw = first && (!at || at < d.when) ? '' : stageQuery(x, d, first).combined;
      const actor = subjectsOf(d, x, first);
      return {
        actor,
        available: at && at >= d.when ? at : '',
        work: raw ? space.probe(raw) : undefined,
        named: nameScores(norm(raw)),
      };
    });
  }
  return (first: boolean, held = false) => {
    if (!cache.has(first)) cache.set(first, prepare(first));
    const views = cache.get(first)!;
    return docs.flatMap((d, i) => {
      const cutoff = views[i].available;
      if (first && !cutoff) return [];
      const active = projects.flatMap((s, p) => (!first || (s.createdAt && s.createdAt < d.when) ? [p] : []));
      const pool: Example[] = [];
      if (day(d.day))
        for (const [key, versions] of groups) {
          if (key === family.get(d.id)) continue;
          if (held && (hours[i].has('') || [...hours[versions[0]]].some((h) => !h || hours[i].has(h))))
            continue;
          const earlier = versions.filter((j) => !first || docs[j].when < d.when);
          const known = earlier
            .flatMap((j) =>
              labels[j].flatMap((r) =>
                r.boundAt && r.boundAt >= docs[j].when && (!first || r.boundAt < d.when)
                  ? [{ j, id: r.scopeId, at: r.boundAt }]
                  : [],
              ),
            )
            .sort((a, b) => a.at.localeCompare(b.at) || a.j - b.j);
          if (!known.length || new Set(known.map((r) => r.id)).size !== 1) continue;
          const { j, id, at } = known[0];
          const p = active.find((p) => projects[p].id === id);
          if (
            p === undefined ||
            !projects[p].createdAt ||
            projects[p].createdAt! > at ||
            !space.populated(j) ||
            earlier.some(
              (k) => !day(docs[k].day) || docs[k].day === d.day || x.deny.has(docs[k].id + ':' + id),
            )
          )
            continue;
          pool.push({ j, p });
        }
      const canUse = (k: number) => !first || (!!views[k].available && views[k].available <= cutoff);
      // Each historical exercise hides its own answer and all same-day
      // examples. No observation from the outer query enters those exercises.
      function choices(k: number) {
        const view = views[k],
          use = canUse(k);
        const stats = projects.map(() => ({
          n: 0,
          sum: 0,
          max: 0,
          second: 0,
          names: 0,
          work: 0,
          peak: 0,
          actor: 0,
          near: 0,
          cross: 0,
        }));
        const sharedProjects = new Set<number>();
        const keys = use ? Array.from(view.actor.keys) : [];
        const contrasts = new Map<string, Set<number>>();
        for (const { j, p } of pool) {
          if (docs[j].day === docs[k].day) continue;
          const t = stats[p],
            b = similarity[k][j],
            w = use ? (view.work?.[j] ?? 0) : 0;
          t.n++;
          t.sum += b;
          t.names += directory[j][p];
          t.work += w;
          t.peak = Math.max(t.peak, w);
          t.second = Math.max(t.second, Math.min(t.max, b));
          t.max = Math.max(t.max, b);
          if (!canUse(j)) continue;
          const common = keys.filter((key) => views[j].actor.keys.has(key));
          if (!common.length) continue;
          for (const key of common) {
            const group = contrasts.get(key) ?? new Set<number>();
            group.add(p);
            contrasts.set(key, group);
          }
          sharedProjects.add(p);
          t.actor++;
          t.near = Math.max(t.near, b);
          t.cross = Math.max(t.cross, w);
        }
        const shared = sharedProjects.size > 1 && [...contrasts.values()].some((s) => s.size > 1);
        const rows = active.map((p) => {
          const t = stats[p],
            count = t.n || 1,
            name = directory[k][p];
          const named = use ? view.named[p] : 0;
          return [
            name,
            exact[k][p],
            Math.log1p(t.n),
            t.sum / count,
            t.max,
            t.second,
            (name * t.names) / count,
            t.max * name,
            named,
            t.work / count,
            t.peak,
            t.peak * name,
            Math.log1p(t.actor),
            t.near,
            t.cross,
          ];
        });
        return { rows, shared, stats };
      }
      const model = learner();
      if (active.length >= 2) for (const { j, p } of pool) model.learn(choices(j).rows, active.indexOf(p));
      const { rows, shared, stats } = choices(i);
      function winner(values: number[]) {
        const ranks = values.map((s, j) => ({ s, p: active[j] })).sort((a, b) => b.s - a.s);
        const [a, b] = ranks;
        if (!b || a.s <= 0 || a.s - b.s <= 1e-8 || x.deny.has(d.id + ':' + projects[a.p].id)) return;
        return { id: projects[a.p].id, gap: a.s - b.s, p: a.p };
      }
      const directoryPick = winner(active.map((p) => directory[i][p]));
      const body = winner(model.score(rows, BODY)),
        work = winner(model.score(rows, WORK)),
        actor = winner(model.score(rows, ACTOR));
      const stage = !!views[i].work;
      const consistent =
        actor && stage && actor.id === body?.id && actor.id === work?.id && stats[actor.p].n >= 2
          ? actor
          : undefined;
      const strong =
        consistent && consistent.gap >= 0.3 && stats[consistent.p].peak > 0 ? consistent.id : undefined;
      return [
        {
          meeting: d.id,
          sources: pool.length,
          shared,
          stage,
          directory: directoryPick?.id,
          body: body?.id,
          work: work?.id,
          actor: actor?.id,
          consistent: consistent?.id,
          strong,
          anchored: strong && directoryPick?.id === strong ? strong : undefined,
        },
      ];
    });
  };
}

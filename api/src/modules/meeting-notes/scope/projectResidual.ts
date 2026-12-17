import { sourceLocator } from './actionSources.js';
import type { LanguageInput } from './projectLanguage.js';
import { witnessStatements } from './projectWitnesses.js';
import { meetingFamilies, eligibleSubject } from './scopeDiscovery.js';

type Doc = LanguageInput['docs'][number];
const clean = (t: string) => t.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const validDay = (s: string) =>
  !!s && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

// A fixed kernel, with no vocabulary or frequencies fitted to future documents.
function vector(text: string) {
  const v = new Map<string, number>();
  for (const word of norm(text).match(/[\p{Script=Han}a-z0-9]+/gu) ?? [])
    for (let i = 0; i + 1 < word.length; i++) {
      const key = word.slice(i, i + 2);
      if (/\p{L}/u.test(key)) v.set(key, (v.get(key) ?? 0) + 1);
    }
  let length = 0;
  for (const [k, n] of v) {
    const w = n ** 0.6;
    length += w * w;
    v.set(k, w);
  }
  for (const [k, w] of v) v.set(k, w / Math.sqrt(length));
  return v;
}
export function kernel(texts: string[]) {
  const postings = new Map<string, [number, number][]>();
  const vectors = texts.map((t) => vector(t.slice(0, 16384)));
  const cache = new Map<number, Float64Array>();
  const query = (v: Map<string, number>) => {
    const out = new Float64Array(texts.length);
    for (const [k, w] of v) for (const [j, x] of postings.get(k) ?? []) out[j] += x * w;
    return out;
  };
  vectors.forEach((v, i) => {
    for (const [key, w] of v) {
      const bucket = postings.get(key) ?? [];
      bucket.push([i, w]);
      postings.set(key, bucket);
    }
  });
  // Only materialize rows used by the selected neighbourhood. Avoid retaining
  // a full workspace matrix when classifying a few unassigned meetings.
  function row(i: number) {
    if (!cache.has(i)) {
      if (cache.size >= 256) cache.delete(cache.keys().next().value!);
      const values = query(vectors[i]);
      if (vectors[i].size) values[i] = 1;
      cache.set(i, values);
    }
    return cache.get(i)!;
  }
  return { row, populated: (i: number) => vectors[i].size > 0, probe: (text: string) => query(vector(text)) };
}

// Solve (K + λI)w = k(query) once per view. The same weights apply to every
// project. Similar examples share credit instead of casting duplicate votes.
export function ridgeWeights(K: Float64Array[], rows: number[], query: Float64Array) {
  const n = rows.length,
    w = new Float64Array(n);
  const r = Float64Array.from(rows, (j) => query[j]),
    p = r.slice(),
    prod = new Float64Array(n);
  const dot = (a: Float64Array, b: Float64Array) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += a[i] * b[i];
    return s;
  };
  let prev = dot(r, r);
  for (let step = 0; step < 64 && prev > 1e-12; step++) {
    for (let i = 0; i < n; i++) {
      const row = K[rows[i]];
      let s = 0.3 * p[i];
      for (let j = 0; j < n; j++) s += row[rows[j]] * p[j];
      prod[i] = s;
    }
    const alpha = prev / dot(p, prod);
    for (let i = 0; i < n; i++) {
      w[i] += alpha * p[i];
      r[i] -= alpha * prod[i];
    }
    const next = dot(r, r);
    for (let i = 0; i < n; i++) p[i] = r[i] + (next / prev) * p[i];
    prev = next;
  }
  return w;
}

export function fragments(name: string) {
  const terms = new Set<string>();
  for (const w of norm(name)
    .replace(/项目$/, '')
    .match(/[a-z]+|[\p{Script=Han}\d]+/gu) ?? []) {
    if (w.length >= 2 && /\p{L}/u.test(w)) terms.add(w);
    if (!/[a-z]/.test(w))
      for (let i = 0; i + 1 < w.length; i++) {
        const part = w.slice(i, i + 2);
        if (/\p{L}/u.test(part)) terms.add(part);
      }
  }
  return [...terms];
}

// Re-query with actual words of anchored decisions, commitments and typed facts.
// The model's canonical entity and inferred object are never inserted in the text.
export function stageQuery(x: LanguageInput, d: Doc, first: boolean) {
  const limit = first ? x.finished.get(d.id) : undefined;
  const work = witnessStatements(d, x, limit);
  const phrases = new Set([work?.decision, work?.commitment].filter((s): s is string => !!s));
  const text = clean(d.text);
  const matches = x.runs.filter(
    (r) => r.workspace === x.workspace && r.meeting === d.id && (first ? r.first : r.last),
  );
  const run = matches[0];
  if (matches.length === 1 && run.runId && run.at >= d.when && (!first || run.at === limit)) {
    const visible = sourceLocator(text),
      raw = text === d.text ? visible : sourceLocator(d.text);
    const body = norm(text);
    for (const f of x.subjects) {
      if (
        f.workspaceId !== x.workspace ||
        f.meetingId !== d.id ||
        f.runId !== run.runId ||
        !f.id ||
        !f.entity ||
        !f.quote ||
        !f.subject ||
        !f.predicate ||
        !f.object ||
        !['company', 'organization', 'project'].includes(f.entityType) ||
        !f.createdAt ||
        f.createdAt < d.when ||
        f.createdAt > run.at ||
        !eligibleSubject(f.subject, body, f.quote)
      )
        continue;
      const hit = visible(f.quote, f.turns);
      if (hit && raw(f.quote, f.turns)?.turn === hit.turn) phrases.add(f.quote);
    }
  }
  // One utterance cannot corroborate itself, even if repeated in another turn.
  const lines = (s?: string) =>
    new Map(
      (s ?? '')
        .split('\n')
        .map((t) => [norm(t).replace(/[^\p{L}\p{N}]/gu, ''), t] as const)
        .filter(([k]) => !!k),
    );
  const decisions = lines(work?.decision);
  const tasks = lines(work?.commitment);
  const distinct = (a: Map<string, string>, b: Map<string, string>) =>
    [...a].flatMap(([k, t]) => (b.has(k) ? [] : [t])).join('\n');
  return {
    combined: [...phrases].join('\n'),
    decision: distinct(decisions, tasks),
    commitment: distinct(tasks, decisions),
  };
}

const hour = (v?: string) =>
  v && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(v) && Number.isFinite(Date.parse(v))
    ? v.slice(0, 13)
    : '';

// Offline diagnostics may compare the two queries on this same historical pool.
export type WorkSample = {
  examples: { j: number; day: string; batch: string; id: string }[];
  decision: Float64Array;
  commitment: Float64Array;
  fit: (rows: number[], query: Float64Array) => Float64Array;
  choose: (q: Float64Array) => string | undefined;
};
type Inspect = (sample: WorkSample) => {
  decision?: string;
  commitment?: string;
  agreement?: string;
  batchStable?: string;
};

// Never use the target's assignment, including as a negative
// label. The hour holdout only removes sources for an additional stress test.
export function residualIndex(x: LanguageInput, inspect?: Inspect) {
  const ws = x.workspace;
  if (!ws) throw Error('workspace required');
  const docs = x.docs
    .filter((d) => d.workspace === ws && d.id && d.when)
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  if (new Set(docs.map((d) => d.id)).size !== docs.length) throw Error('duplicate meeting');
  const texts = docs.map((d) => norm(clean(d.text)));
  const families = meetingFamilies(
    docs.map((d, i) => ({ id: d.id, text: texts[i] })),
    new Map(docs.map((d) => [d.id, d.family ?? d.id])),
  );
  const group = new Map<string, number[]>();
  docs.forEach((d, i) => {
    const k = families.get(d.id)!;
    const g = group.get(k) ?? [];
    g.push(i);
    group.set(k, g);
  });
  const labels = docs.map((d) => x.refs.filter((r) => r.meetingId === d.id && r.kind === 'project'));
  const hours = new Map(
    [...group].map(([k, list]) => [k, new Set(list.flatMap((i) => labels[i].map((r) => hour(r.boundAt))))]),
  );
  const catalog = x.catalog
    .filter((s) => s.workspace === ws && s.status === 'active' && s.kind === 'project')
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((s) => {
      const terms = fragments(s.name);
      return {
        ...s,
        score: texts.map(
          (t) =>
            terms.reduce((v, key) => v + Math.log(t.split(key).length), 0) / Math.sqrt(terms.length || 1),
        ),
      };
    });
  const { row, populated, probe } = kernel(texts);
  const stages = new Map<string, { combined: Float64Array; decision: string; commitment: string }>();
  return (
    first: boolean,
    held = false,
    related?: ReadonlyMap<string, ReadonlySet<string>>,
    focus?: { targets: ReadonlySet<string>; omitClosest: boolean },
  ) => {
    if (first && related) throw Error('current links are for backfill stress testing only');
    const excluded = new Map<string, Set<string>>();
    for (const [id, peers] of related ?? []) {
      const target = families.get(id);
      if (!target) continue;
      const others = excluded.get(target) ?? new Set<string>();
      for (const peer of peers) {
        const source = families.get(peer);
        if (source) others.add(source);
      }
      excluded.set(target, others);
    }
    return docs.flatMap((d, i) => {
      if (focus && !focus.targets.has(d.id)) return [];
      const finished = x.finished.get(d.id);
      if (first && (!finished || finished < d.when)) return [];
      const projects = catalog.filter((s) => !first || (s.createdAt && s.createdAt < d.when));
      const own = families.get(d.id)!;
      const blockedHours = held ? hours.get(own) : undefined;
      const pool: { j: number; id: string; batch?: string }[] = [];
      for (const [k, list] of group) {
        if (k === own || excluded.get(own)?.has(k) || !validDay(d.day)) continue;
        if (
          blockedHours &&
          (blockedHours.has('') || [...hours.get(k)!].some((h) => !h || blockedHours.has(h)))
        )
          continue;
        const past = list.filter((j) => !first || docs[j].when < d.when);
        const known = past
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
        const scope = projects.find((s) => s.id === id);
        if (
          !scope ||
          !scope.createdAt ||
          scope.createdAt > at ||
          !populated(j) ||
          past.some(
            (t) => !validDay(docs[t].day) || docs[t].day === d.day || x.deny.has(docs[t].id + ':' + id),
          )
        )
          continue;
        const batch = inspect && known.every((r) => hour(r.at) === hour(at)) ? hour(at) : undefined;
        pool.push({ j, id, batch });
      }
      const similarities = row(i);
      if (focus) {
        pool.sort((a, b) => similarities[b.j] - similarities[a.j]);
        // Bound the linear solve. Keep a tied cutoff out of the vote rather
        // than breaking an evidence tie using an asset identifier.
        if (pool.length > 192) {
          const cut = similarities[pool[192].j];
          pool.splice(pool.findIndex((p) => similarities[p.j] <= cut + 1e-8));
        }
        if (pool.length < 4) return [];
        const nearest = pool.filter((p) => similarities[pool[0].j] - similarities[p.j] <= 1e-8);
        if (new Set(nearest.map((p) => p.id)).size !== 1) return [];
        const leader = nearest[0].id;
        const best = projects.find((s) => s.id === leader);
        if (!best?.score[i] || projects.some((s) => s !== best && s.score[i] >= best.score[i])) return [];
        if (focus.omitClosest) {
          const days = new Set(nearest.map((p) => docs[p.j].day));
          for (let l = pool.length - 1; l >= 0; l--) if (days.has(docs[pool[l].j].day)) pool.splice(l, 1);
        }
      }
      const rows = pool.map((a) => a.j);
      const enough = new Set(pool.map((a) => a.id)).size >= 2;
      const sum = (j: number) => projects.reduce((v, s) => v + s.score[j], 0) || 1;
      const denom = [...rows, i].map(sum);
      const key = JSON.stringify([first, d.id]);
      let views = stages.get(key);
      if (!views) {
        const evidence = stageQuery(x, d, first);
        if (focus && (!evidence.decision || !evidence.commitment)) return [];
        views = { ...evidence, combined: probe(evidence.combined) };
        if (!focus) stages.set(key, views);
      }
      const scores: Float64Array[] = [];
      if (enough) for (const j of rows) scores[j] = row(j);
      const weight = (q: Float64Array) =>
        enough ? ridgeWeights(scores, rows, q) : new Float64Array(rows.length);
      const body = weight(similarities),
        stage = weight(views.combined);
      const candidates = projects.map((s) => {
        const name = s.score[i] / denom[rows.length];
        let ridge = 0,
          adjust = 0,
          work = 0,
          mass = 0,
          nearest = 0,
          n = 0;
        pool.forEach(({ id, j }, l) => {
          if (s.id === id) {
            mass += similarities[j] ** 2;
            nearest = Math.max(nearest, similarities[j]);
            n++;
            ridge += body[l];
            work += stage[l];
          }
          adjust += (body[l] * s.score[j]) / denom[l];
        });
        // The examples predict corrections to the name-only scores, not a second copy
        // of their directory evidence. Neither scores nor margins are probabilities.
        return {
          id: s.id,
          n,
          name,
          ridge,
          stage: work,
          nearest: enough ? nearest : 0,
          joint: name + ridge - adjust,
          // Shrink the correction separately for each project. A project with
          // no comparable examples keeps its directory score.
          weighted: name + (ridge - adjust) * (mass / (1 + mass)),
        };
      });
      const winner = (value: (candidate: (typeof candidates)[number]) => number) => {
        const [a, b] = [...candidates].sort((a, b) => value(b) - value(a));
        if (!b || value(a) <= 0 || value(a) - value(b) <= 1e-8 || x.deny.has(d.id + ':' + a.id)) return;
        return { id: a.id, n: a.n, gap: value(a) - value(b) };
      };
      const top = (k: 'nearest' | 'name' | 'ridge' | 'joint' | 'stage' | 'weighted') => winner((c) => c[k]);
      const name = top('name')?.id,
        nearest = top('nearest')?.id,
        ridge = top('ridge'),
        joint = top('joint')?.id,
        stageId = top('stage')?.id;
      const same = ridge && joint === ridge.id && stageId === joint;
      const stable = same && ridge.gap >= 0.3 && name === joint ? joint : undefined;
      const choose = (q: Float64Array) => {
        const weights = weight(q);
        const totals = new Map<string, number>();
        pool.forEach((p, l) => totals.set(p.id, (totals.get(p.id) ?? 0) + weights[l]));
        return winner((c) => totals.get(c.id) ?? 0)?.id;
      };
      const corroborated = (id: string) => {
        if (!views.decision || !views.commitment) return false;
        const days = new Set(
          pool
            .filter((p, l) => p.id === id && similarities[p.j] > 0 && body[l] > 0)
            .map((p) => docs[p.j].day),
        );
        if (days.size < 2) return false;
        // Keep the historical pool fixed. Neither query contains the other
        // action, directory scores, or the model's inferred subject.
        return [views.decision, views.commitment].every((text) => choose(probe(text)) === id);
      };
      const work =
        inspect && enough && views.decision && views.commitment
          ? inspect({
              examples: pool.map(({ j, id, batch }) => ({ j, id, day: docs[j].day, batch: batch ?? '' })),
              decision: probe(views.decision),
              commitment: probe(views.commitment),
              choose,
              fit: (subset, q) => ridgeWeights(scores, subset, q),
            })
          : undefined;
      const verified = work?.batchStable;
      return [
        {
          ...work,
          unnamed: verified && !projects.find((s) => s.id === verified)?.score[i] ? verified : undefined,
          meeting: d.id,
          sources: pool.length,
          support: new Map(candidates.map((c) => [c.id, c.n])),
          name,
          nearest,
          ridge: ridge?.id,
          joint,
          stage: stageId,
          weighted: top('weighted')?.id,
          few: ridge && ridge.n <= 2 ? ridge.id : undefined,
          agreed: same ? joint : undefined,
          stable,
          separate: stable && corroborated(stable) ? stable : undefined,
        },
      ];
    });
  };
}

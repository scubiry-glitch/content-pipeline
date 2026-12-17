import type { StageEndpoint, StageRelation } from '../../content-library/index.js';
import { sourceLocator } from './actionSources.js';
import { meetingFamilies } from './scopeDiscovery.js';
import { witnessStatements, type WitnessInput } from './projectWitnesses.js';

type Doc = WitnessInput['docs'][number];
type Mode = 'first' | 'day' | 'week' | 'weekRecorded' | 'weekUnrecorded' | 'feedback' | 'directory' | 'back';
export type LanguageInput = WitnessInput & {
  runs: { workspace: string; meeting: string; runId?: string; at: string; first: boolean; last: boolean }[];
  subjects: (StageRelation & Pick<StageEndpoint, 'entity' | 'entityType'>)[];
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const clean = (s: string) => s.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
function terms(text: string) {
  const out = new Set<string>();
  for (const word of norm(text).match(/[\p{Script=Han}a-z0-9]+/gu) ?? [])
    for (let i = 0; i + 4 <= word.length; i++) {
      const t = word.slice(i, i + 4);
      if (!/^\d+$/.test(t)) out.add(t);
    }
  return out;
}

// A repeated grammatical subject defines a comparison set only. Never emit it as a label.
export function subjectsOf(d: Doc, input: LanguageInput, first: boolean) {
  const run = input.runs.find(
    (r) => r.workspace === d.workspace && r.meeting === d.id && (first ? r.first : r.last),
  );
  const keys = new Set<string>();
  if (!run?.runId || !run.at || run.at < d.when || (first && input.finished.get(d.id) !== run.at))
    return { at: '', keys };
  const rows = input.subjects.filter(
    (f) =>
      f.workspaceId === d.workspace &&
      f.meetingId === d.id &&
      f.runId === run.runId &&
      f.id &&
      f.entity &&
      f.subject &&
      f.predicate &&
      f.object &&
      f.quote &&
      f.createdAt >= d.when &&
      f.createdAt <= run.at &&
      ['company', 'organization'].includes(f.entityType),
  );
  if (!rows.length) return { at: run.at, keys };
  const text = clean(d.text),
    locate = sourceLocator(text),
    raw = d.text === text ? locate : sourceLocator(d.text);
  const hits = rows.flatMap((f) => {
    const h = locate(f.quote, f.turns);
    return h && raw(f.quote, f.turns)?.turn === h.turn ? [{ f, turn: h.turn }] : [];
  });
  for (const { f, turn } of hits) {
    const name = norm(f.subject);
    if (
      name.length < 2 ||
      !norm(text).includes(name) ||
      rows.some((g) => norm(g.subject) === name && g.entity !== f.entity)
    )
      continue;
    if (
      hits.some(
        ({ f: g, turn: b }) =>
          b !== turn &&
          f.id !== g.id &&
          f.entity === g.entity &&
          g.entityType === f.entityType &&
          norm(g.subject) === name &&
          norm(g.quote) !== norm(f.quote) &&
          (g.predicate !== f.predicate || g.object !== f.object),
      )
    )
      keys.add(JSON.stringify([f.entity, f.entityType, name]));
  }
  return { at: run.at, keys };
}

type Source = { scope: string; index: number; batch?: string };
function feedbackHour(at?: string) {
  return at && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) && Number.isFinite(Date.parse(at))
    ? at.slice(0, 13)
    : '';
}

// Only for blocked historical validation. Never infer eligibility at runtime
// from the time at which a target was subsequently assigned.
export function feedbackBatches(docs: Doc[], families: Map<string, string>, refs: LanguageInput['refs'][]) {
  const batches = new Map<string, Set<string>>();
  docs.forEach((d, i) => {
    const family = families.get(d.id)!;
    const values = batches.get(family) ?? new Set<string>();
    for (const r of refs[i]) values.add(feedbackHour(r.boundAt));
    batches.set(family, values);
  });
  return docs.map((d) => batches.get(families.get(d.id)!)!);
}
type Split = { action: Set<string>; rest: Set<string> };
const validDay = (s: string) =>
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;

// Only the binding cutoff moves. Keep the exact UTC fractional second from PostgreSQL.
function bindingLimit(when: string, mode: Mode) {
  if (mode === 'first') return when;
  if (mode !== 'day' && mode !== 'week' && mode !== 'weekRecorded' && mode !== 'weekUnrecorded')
    return undefined;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(when) || !Number.isFinite(Date.parse(when))) return '';
  return (
    new Date(Date.parse(when) + (mode === 'day' ? 1 : 7) * 86400000).toISOString().slice(0, 10) +
    when.slice(10)
  );
}

// Each meeting family contributes at most one observation per term. Compare
// its rate within the project to its background rate in the eligible pool.
// Shrink by three background observations to dampen one-off coincidences.
function compare(pool: Source[], query: Set<string>, postings: Map<string, number[]>, split?: Split) {
  const labels = new Map(pool.map((r) => [r.index, r.scope]));
  const sizes = new Map<string, number>();
  for (const s of labels.values()) sizes.set(s, (sizes.get(s) ?? 0) + 1);
  const score = [new Map<string, number>(), new Map<string, number>(), new Map<string, number>()];
  const support = new Map<string, Set<number>>();
  if (sizes.size >= 2)
    for (const t of query) {
      const hits = new Map<string, number[]>();
      let total = 0;
      for (const i of postings.get(t) ?? []) {
        const p = labels.get(i);
        if (!p) continue;
        const list = hits.get(p) ?? [];
        list.push(i);
        hits.set(p, list);
        total++;
      }
      const rate = total / labels.size;
      for (const [p, list] of hits) {
        const gain = Math.log((list.length + 3 * rate) / ((sizes.get(p)! + 3) * rate));
        if (gain <= 1e-10) continue;
        const used = support.get(p) ?? new Set<number>();
        for (const i of list) used.add(i);
        support.set(p, used);
        const add = (m: Map<string, number>) => m.set(p, (m.get(p) ?? 0) + gain);
        add(score[0]);
        // Repeated text shared by action and background cannot support both.
        if (split?.action.has(t) && !split.rest.has(t)) add(score[1]);
        if (split?.rest.has(t) && !split.action.has(t)) add(score[2]);
      }
    }
  const [body, action, rest] = score.map((m) => {
    const [a, b] = [...m].sort((x, y) => y[1] - x[1]);
    return a && (!b || a[1] - b[1] > 1e-8) ? a[0] : undefined;
  });
  return {
    body,
    action,
    rest,
    shared: sizes.size >= 2,
    repeated: body && support.get(body)!.size >= 2 ? body : undefined,
  };
}

export function projectLanguage(input: LanguageInput) {
  const ws = input.workspace;
  if (!ws) throw Error('workspace required');
  const docs = input.docs
    .filter((d) => d.workspace === ws && d.id && d.when)
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  if (new Set(docs.map((d) => d.id)).size !== docs.length) throw Error('duplicate meeting');
  const families = meetingFamilies(
    docs.map((d) => ({ ...d, text: clean(d.text) })),
    new Map(docs.map((d) => [d.id, d.family ?? d.id])),
  );
  const projects = new Map(
    input.catalog
      .filter((s) => s.workspace === ws && s.kind === 'project' && s.status === 'active')
      .map((s) => [s.id, s]),
  );
  const refs = docs.map((d) => input.refs.filter((r) => r.kind === 'project' && r.meetingId === d.id));
  const posts = new Map<string, number[]>();
  const words = docs.map((d, i) => {
    const unique = terms(clean(d.text).slice(0, 16384));
    for (const t of unique) {
      const arr = posts.get(t) ?? [];
      arr.push(i);
      posts.set(t, arr);
    }
    return unique;
  });
  // Inverted index is only a lookup. All frequencies and project membership
  // are recalculated on the allowed prefix without any version of the query.
  const cache = new Map<boolean, ReturnType<typeof prepare>>();
  function prepare(first: boolean) {
    return docs.map((d) => {
      const limit = first ? input.finished.get(d.id) : undefined;
      const parts = witnessStatements(d, input, limit);
      return {
        org: subjectsOf(d, input, first),
        split: parts
          ? { action: terms(parts.decision + '\n' + parts.commitment), rest: terms(parts.remaining) }
          : undefined,
      };
    });
  }
  const batches = feedbackBatches(docs, families, refs);
  return (mode: Mode, holdout?: 'hour') => {
    const first = mode !== 'back';
    if (!cache.has(first)) cache.set(first, prepare(first));
    const features = cache.get(first)!;
    return docs.flatMap((d, i) => {
      const at = input.finished.get(d.id);
      if (first && (!at || at < d.when)) return [];
      const withheld = holdout ? batches[i] : undefined;
      if (withheld?.has('')) return [];
      const boundBefore = bindingLimit(d.when, mode);
      const grouped = new Map<string, number[]>();
      docs.forEach((x, j) => {
        const f = families.get(x.id)!;
        if (f === families.get(d.id) || (first && x.when >= d.when)) return;
        const group = grouped.get(f) ?? [];
        group.push(j);
        grouped.set(f, group);
      });
      const pool: Source[] = [];
      for (const group of grouped.values()) {
        const stamps = batches[group[0]];
        if (withheld && (stamps.has('') || [...stamps].some((t) => withheld.has(t)))) continue;
        const known = group.flatMap((j) =>
          refs[j]
            .filter(
              (r) =>
                r.boundAt &&
                r.boundAt >= docs[j].when &&
                (boundBefore === undefined || r.boundAt < boundBefore) &&
                (r.boundAt < d.when ||
                  ((mode !== 'weekRecorded' || r.confirmed === true) &&
                    (mode !== 'weekUnrecorded' || r.confirmed === false))),
            )
            .map((r) => ({ index: j, scope: r.scopeId })),
        );
        if (!known.length || new Set(known.map((r) => r.scope)).size !== 1) continue;
        const { scope } = known[0],
          p = projects.get(scope);
        if (!p || (first && mode !== 'directory' && (!p.createdAt || p.createdAt >= d.when))) continue;
        if (
          group.some(
            (j) =>
              input.deny.has(docs[j].id + ':' + scope) || !validDay(docs[j].day) || docs[j].day === d.day,
          )
        )
          continue;
        // Only one registration hour per source family can enter either panel.
        pool.push({ ...known[0], batch: withheld && stamps.size === 1 ? [...stamps][0] : undefined });
      }
      const valid = validDay(d.day) ? pool : [];
      const org = features[i].org;
      const contrasts = [...org.keys]
        .map((k) =>
          valid.filter(({ index: j }) => {
            const prior = features[j].org;
            return (!first || prior.at <= at!) && prior.keys.has(k);
          }),
        )
        .filter((set) => new Set(set.map((x) => x.scope)).size >= 2);
      const same = contrasts.length === 1 ? contrasts[0] : [];
      const full = compare(valid, words[i], posts, features[i].split);
      const restricted = compare(same, words[i], posts);
      const paired =
        full.action && full.action === full.rest && full.action === full.repeated ? full.action : undefined;
      let panel: string | undefined;
      if (withheld && full.repeated) {
        const hours = [...new Set(valid.flatMap((r) => (r.batch ? [r.batch] : [])))].sort();
        const half = new Set(hours.filter((_, j) => j % 2 === 0));
        if (
          hours.length > 1 &&
          [true, false].every(
            (left) =>
              compare(
                valid.filter((r) => r.batch && half.has(r.batch) === left),
                words[i],
                posts,
              ).body === full.repeated,
          )
        )
          panel = full.repeated;
      }
      const safe = (s?: string) => (s && !input.deny.has(d.id + ':' + s) ? s : undefined);
      const body = safe(full.body),
        action = safe(full.action),
        rest = safe(full.rest),
        within = safe(restricted.body);
      return [
        {
          meeting: d.id,
          body,
          action,
          rest,
          within,
          shared: restricted.shared,
          repeated: safe(full.repeated),
          paired: safe(paired),
          panel: safe(panel),
          panelStage: panel === paired ? safe(panel) : undefined,
          panelOrg: panel === within ? safe(panel) : undefined,
          consistent: within && within === full.repeated ? within : undefined,
        },
      ];
    });
  };
}

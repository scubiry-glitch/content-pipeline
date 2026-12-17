import { projectContrast } from '../../src/modules/meeting-notes/scope/projectContrast.js';
import type { JointChoice, WorkGroup } from '../../src/modules/meeting-notes/scope/projectForest.js';
type Input = Parameters<typeof projectContrast>;
type Choice = { meeting: string; scope: string };
type Review = Choice & { accepted: boolean };
type Actual = ReadonlyMap<string, Set<string>>;
const one = (actual: Actual, id: string) => {
  const labels = actual.get(id);
  return labels?.size === 1 ? [...labels][0] : undefined;
};

// One meeting pair may share many actions. Audit each pair only once and
// keep the strongest available evidence on each axis, after grouping.
export function pairAudit(groups: WorkGroup[], actual: Actual, reviews: Review[], sample: string[]) {
  const selected = new Set(sample);
  const confirmed = new Set(
    reviews.filter((r) => r.accepted && one(actual, r.meeting) === r.scope).map((r) => r.meeting),
  );
  const pairs = new Map<
    string,
    { same: boolean; both: boolean; goal: boolean; owner: boolean; object: boolean }
  >();
  for (const g of groups)
    for (const e of g.edges) {
      const a = e.a.meeting,
        b = e.b.meeting;
      if (!selected.has(a) && !selected.has(b)) continue;
      const x = one(actual, a),
        y = one(actual, b);
      if (!x || !y) continue;
      const key = JSON.stringify([a, b].sort());
      const value = pairs.get(key) ?? {
        same: x === y,
        both: confirmed.has(a) && confirmed.has(b),
        goal: false,
        owner: false,
        object: false,
      };
      value.goal ||= e.goal;
      value.owner ||= e.owner;
      value.object ||= e.object;
      pairs.set(key, value);
    }
  const count = (items: Array<{ same: boolean }>) => ({
    total: items.length,
    same: items.filter((t) => t.same).length,
  });
  const all = [...pairs.values()];
  return {
    all: count(all),
    bothReviewed: count(all.filter((p) => p.both)),
    goal: count(all.filter((p) => p.goal)),
    owner: count(all.filter((p) => p.owner)),
    object: count(all.filter((p) => p.object)),
  };
}

export function contrastReplay<T extends { covered: number }>(
  ws: string,
  index: Input[1],
  catalog: Input[2],
  deny: Input[3],
  actual: Actual,
  reviews: Review[],
  groups: WorkGroup[],
  score: (first: boolean, ids: string[], extra: Choice[]) => T,
) {
  const model = projectContrast(ws, index, catalog, deny);
  const rows = new Map(index.cards.rows.map((r) => [r.id, r]));
  const created = new Map(catalog.map((s) => [s.id, s.createdAt]));
  const cache = new Map<string, ReturnType<typeof model.predict>>();
  return (
    sample: string[],
    first: boolean,
    predictions: JointChoice[],
    existing: (Choice & { kind: string })[],
  ) => {
    const selected = new Set(sample);
    const queries = predictions
      .filter((p) => selected.has(p.meeting) && !p.accepted)
      .map((p) => {
        const key = first + ':' + p.meeting;
        if (!cache.has(key)) cache.set(key, model.predict(p.meeting, first));
        return { ...cache.get(key)!, connected: !!p.groups };
      });
    const audit = (field: 'ranked' | 'agreed' | 'accepted') => {
      const result = {
        hit: 0,
        conflict: 0,
        unknown: 0,
        ambiguous: 0,
        unnamedHit: 0,
        unnamedConflict: 0,
        disconnected: 0,
      };
      for (const q of queries) {
        const s = q[field];
        if (!s) continue;
        if (!q.connected) result.disconnected++;
        const ref = actual.get(q.meeting);
        if (!ref?.size) {
          result.unknown++;
          continue;
        }
        if (ref.size > 1) {
          result.ambiguous++;
          continue;
        }
        const hit = ref.has(s);
        result[hit ? 'hit' : 'conflict']++;
        if (!rows.get(q.meeting)?.named.includes([...ref][0]))
          result[hit ? 'unnamedHit' : 'unnamedConflict']++;
      }
      return result;
    };
    const prior = existing.filter((t) => selected.has(t.meeting));
    const forest = predictions.flatMap((p) =>
      p.accepted && selected.has(p.meeting) ? [{ meeting: p.meeting, scope: p.accepted }] : [],
    );
    const added = queries.flatMap((q) => (q.accepted ? [{ meeting: q.meeting, scope: q.accepted }] : []));
    const projects = [...prior.filter((t) => t.kind === 'project'), ...forest, ...added];
    const after = score(first, sample, projects);
    const clients = new Set(
      prior
        .filter((t) => t.kind === 'client' && !projects.some((p) => p.meeting === t.meeting))
        .map((t) => t.meeting),
    );
    const total = score(first, sample, []);
    const available = (id: string, scope: string) =>
      !!created.get(scope) && created.get(scope)! < (rows.get(id)?.when ?? '');
    const valid = sample.filter((id) => one(actual, id));
    const missing = queries.filter((q) => !q.connected);
    return {
      base: total.covered + new Set(prior.map((t) => t.meeting)).size + forest.length,
      covered: after.covered + clients.size,
      after,
      priorClients: clients.size,
      availableClients: [...clients].filter((id) =>
        prior.some((p) => p.meeting === id && p.kind === 'client' && available(id, p.scope)),
      ).length,
      refs: valid.length,
      availableRefs: valid.filter((id) => available(id, one(actual, id)!)).length,
      reviewed: valid.filter((id) =>
        reviews.some((r) => r.accepted && r.meeting === id && r.scope === one(actual, id)),
      ).length,
      disconnected: missing.length,
      disconnectedRefs: missing.filter((q) => one(actual, q.meeting)).length,
      disconnectedActions: missing.filter((q) => index.data.get(q.meeting)?.actions.length).length,
      disconnectedGoals: missing.filter((q) => index.data.get(q.meeting)?.goal.length).length,
      ranked: audit('ranked'),
      agreed: audit('agreed'),
      accepted: audit('accepted'),
      ...(!first ? { pairs: pairAudit(groups, actual, reviews, sample) } : {}),
    };
  };
}
// Test the proposed method on all meetings, including those covered by other
// classifiers. Recompute from scratch without one supporting family at a time.
export function contrastStability(
  ws: string,
  index: Input[1],
  catalog: Input[2],
  deny: Input[3],
  refs: { kind: string; meetingId: string; scopeId: string }[],
  sample: string[],
) {
  const rows = index.cards.rows;
  const families = new Map(rows.map((r) => [r.id, r.family]));
  const model = projectContrast(ws, index, catalog, deny);
  const evaluate = (first: boolean) => {
    const predictions = rows
      .filter((r) => sample.includes(r.id))
      .map((row) => {
        const p = model.predict(row.id, first);
        const stable =
          p.accepted &&
          p.sources.length > 0 &&
          p.sources.every((id) => {
            const reduced = {
              ...index,
              cards: { ...index.cards, rows: rows.filter((r) => r.family !== families.get(id)) },
            };
            const next = projectContrast(ws, reduced, catalog, deny).predict(row.id, first);
            return next.accepted === p.accepted && p.actions.every((k) => next.actions.includes(k));
          });
        return { row, scope: p.accepted, stable };
      });
    function audit(items: typeof predictions) {
      const result = { hit: 0, conflict: 0, unknown: 0, ambiguous: 0, unnamedHit: 0, unnamedConflict: 0 };
      for (const { row, scope } of items) {
        if (!scope) continue;
        const labels = new Set(
          refs
            .filter(
              (t) => t.meetingId === row.id && t.kind === 'project' && !deny.has(row.id + ':' + t.scopeId),
            )
            .map((t) => t.scopeId),
        );
        if (!labels.size) {
          result.unknown++;
          continue;
        }
        if (labels.size > 1) {
          result.ambiguous++;
          continue;
        }
        const hit = labels.has(scope);
        result[hit ? 'hit' : 'conflict']++;
        if (!row.named.includes([...labels][0])) result[hit ? 'unnamedHit' : 'unnamedConflict']++;
      }
      return result;
    }
    const stable = predictions.filter((p) => p.stable);
    return {
      total: sample.length,
      eligible: predictions.length,
      accepted: audit(predictions),
      stable: audit(stable),
      stableNamed: audit(stable.filter((p) => p.scope && p.row.named.includes(p.scope))),
    };
  };
  return { first: evaluate(true), back: evaluate(false) };
}

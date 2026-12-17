import type { BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
type Kind = BusinessScope['kind'];
export type Proposal = { meeting: string; scope: string } | { meeting: string; kind: Kind; name: string };
export type Layer = { name: string; rows: Proposal[] };
type Input = {
  workspace: string;
  docs: { id: string; workspace: string; when: string; family?: string }[];
  catalog: (BusinessScope & { workspace: string; createdAt?: string })[];
  refs: { meetingId: string; kind: string; scopeId: string; boundAt?: string; confirmed?: boolean }[];
  deny: ReadonlySet<string>;
  roots: ReadonlySet<string>;
};
type Pick = { kind: Kind; id: string; novel: boolean };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const counts = () => ({ hit: 0, conflict: 0, unknown: 0, novel: 0 });
const empty = () => ({
  covered: 0,
  roots: 0,
  verified: 0,
  risk: 0,
  unknown: 0,
  novel: 0,
  project: counts(),
  client: counts(),
});

// Fill only empty meetings. Labels are used below only to grade frozen choices.
// A projected first pass filters winners, never promotes a runner-up after a veto.
export function freezeStack(input: Input, layers: Layer[], first: boolean) {
  if (!input.workspace) throw Error('workspace required');
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const catalog = input.catalog.filter((s) => s.workspace === input.workspace);
  const active = new Map(catalog.filter((s) => s.status === 'active').map((s) => [s.id, s]));
  const denied = (m: string, id: string) => input.deny.has(m + ':' + id);
  const kept = new Map<string, Pick[]>();
  const votes = new Map<string, Pick[][]>();
  const admitted: Map<string, Pick[]>[] = [];
  const frozen = layers.map(({ name, rows }) => {
    const buckets = new Map<string, Map<string, Pick>>();
    let late = 0;
    for (const row of rows) {
      const m = docs.get(row.meeting);
      if (!m) continue;
      let pick: Pick;
      if ('scope' in row) {
        const s = active.get(row.scope);
        if (!s || denied(m.id, s.id)) continue;
        if (first && (!s.createdAt || !m.when || s.createdAt >= m.when)) {
          late++;
          continue;
        }
        pick = { kind: s.kind, id: s.id, novel: false };
      } else {
        const key = norm(row.name);
        if (!key) continue;
        const matches = catalog.filter(
          (s) => s.kind === row.kind && [s.name, ...(s.aliases ?? [])].some((t) => norm(t) === key),
        );
        if (matches.some((s) => s.status !== 'active' || denied(m.id, s.id))) continue;
        pick = { kind: row.kind, id: 'new:' + row.kind + ':' + key, novel: true };
      }
      const bucket = buckets.get(m.id) ?? new Map<string, Pick>();
      bucket.set(pick.id, pick);
      buckets.set(m.id, bucket);
    }
    let overlap = 0,
      disagree = 0,
      competing = 0;
    const eligible = new Map<string, Pick[]>();
    admitted.push(eligible);
    const gain = new Map<string, Pick[]>();
    for (const [id, choices] of buckets) {
      const all = [...choices.values()];
      const multiple = all.filter((t) => t.kind === 'project').length > 1;
      if (multiple) competing++;
      const safe = multiple ? all.filter((t) => t.kind === 'client') : all;
      if (!safe.length) continue;
      eligible.set(id, safe);
      votes.set(id, [...(votes.get(id) ?? []), safe]);
      const existing = kept.get(id);
      if (existing) {
        overlap++;
        if (
          existing.some(
            (x) => x.kind === 'project' && safe.some((y) => y.kind === 'project' && x.id !== y.id),
          )
        )
          disagree++;
        continue;
      }
      kept.set(id, safe);
      gain.set(id, safe);
    }
    return {
      name,
      standalone: overlap + gain.size,
      overlap,
      added: gain.size,
      covered: kept.size,
      disagree,
      competing,
      late,
      gain,
    };
  });
  const support = { one: 0, multiple: 0, sharedChoice: 0, opposingProjects: 0 };
  const common = new Map<string, Pick[]>();
  const best = new Map<string, Pick[]>();
  const guarded = new Map(frozen[0]?.gain ?? []);
  for (const [id, groups] of votes) {
    support[groups.length > 1 ? 'multiple' : 'one']++;
    const mentions = new Map<string, { choice: Pick; n: number }>();
    for (const p of groups.flat()) {
      const key = JSON.stringify([p.kind, p.id]);
      mentions.set(key, { choice: p, n: (mentions.get(key)?.n ?? 0) + 1 });
    }
    const unique = [...mentions.values()];
    const conflict = unique.filter((t) => t.choice.kind === 'project').length > 1;
    if (conflict) support.opposingProjects++;
    const both = unique.filter((t) => t.n >= 2);
    if (both.length) support.sharedChoice++;
    const safe = both.filter((t) => !conflict || t.choice.kind !== 'project').map((t) => t.choice);
    if (safe.length) common.set(id, safe);
    const [winner, runner] = both
      .filter((t) => !conflict || t.choice.kind !== 'project')
      .sort((a, b) => b.n - a.n);
    if (winner && winner.n !== runner?.n) {
      best.set(id, [winner.choice]);
      if (!guarded.has(id)) guarded.set(id, [winner.choice]);
    }
  }
  const refs = input.refs.filter(
    (r) => active.get(r.scopeId)?.kind === r.kind && !denied(r.meetingId, r.scopeId),
  );
  const score = (set: Map<string, Pick[]>) => {
    const stats = empty(),
      families = new Set<string>();
    for (const [id, choices] of set) {
      families.add(docs.get(id)?.family ?? id);
      stats.covered++;
      if (input.roots.has(id)) stats.roots++;
      if (choices.some((c) => c.novel)) stats.novel++;
      let risk = false,
        unknown = false;
      for (const c of choices) {
        const expected = refs.filter((r) => r.meetingId === id && r.kind === c.kind);
        const verdict = c.novel
          ? 'novel'
          : !expected.length
            ? 'unknown'
            : expected.some((r) => r.scopeId === c.id)
              ? 'hit'
              : 'conflict';
        stats[c.kind][verdict]++;
        if (verdict === 'conflict') risk = true;
        if (verdict === 'unknown' || verdict === 'novel') unknown = true;
      }
      stats[risk ? 'risk' : unknown ? 'unknown' : 'verified']++;
    }
    return { ...stats, families: families.size };
  };
  return { docs, active, refs, admitted, kept, frozen, votes, support, common, best, guarded, score };
}

export function stackReport(input: Input, layers: Layer[], first: boolean) {
  const { docs, kept, frozen, votes, support, common, best, guarded, score } = freezeStack(
    input,
    layers,
    first,
  );
  return {
    size: docs.size,
    total: score(kept),
    support,
    uncontested: score(common),
    bestSupported: score(best),
    guarded: score(guarded),
    layers: frozen.map(({ gain, ...row }) => ({
      ...score(gain),
      ...row,
      exclusive: [...gain.keys()].filter((id) => votes.get(id)?.length === 1).length,
    })),
  };
}

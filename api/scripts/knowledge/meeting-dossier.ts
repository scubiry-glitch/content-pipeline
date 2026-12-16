import {
  compileDossiers,
  reviewCriteria,
  type DossierResult,
} from '../../src/modules/meeting-notes/scope/projectDossier.js';

type Inputs = Parameters<typeof compileDossiers>;
type Reference = { meetingId: string; scopeId: string; kind: string };
type Choice = { meeting: string; scope: string };
type Score = { covered: number };
const distinct = <T>(values: T[]) => [...new Set(values)];

export function dossierReport<T extends Score>(
  predictions: DossierResult[],
  sample: string[],
  refs: Reference[],
  deny: ReadonlySet<string>,
  score: (ids: string[], extra: Choice[]) => T,
) {
  const open = new Set(sample.filter((id) => !score([id], []).covered));
  const labels = new Map<string, Set<string>>();
  for (const x of refs) {
    if (x.kind !== 'project' || deny.has(x.meetingId + ':' + x.scopeId)) continue;
    const s = labels.get(x.meetingId) ?? new Set<string>();
    s.add(x.scopeId);
    labels.set(x.meetingId, s);
  }
  const actual = (id: string) => {
    const s = labels.get(id);
    return s?.size === 1 ? [...s][0] : undefined;
  };
  const rows = predictions.filter((p) => open.has(p.meeting));
  // Inspect provenance only after all predictions are frozen. One project
  // may appear in hundreds of dossiers, but a source family counts once.
  const origins = new Map<string, { proposed: Set<string>; reference: Set<string> }>();
  for (const row of rows)
    for (const [id, dossier] of row.dossiers)
      for (const source of dossier.sources) {
        const group = origins.get(source.family) ?? {
          proposed: new Set<string>(),
          reference: new Set<string>(),
        };
        group.proposed.add(id);
        for (const label of labels.get(source.meeting) ?? []) group.reference.add(label);
        origins.set(source.family, group);
      }
  const sources = { records: origins.size, hit: 0, conflict: 0, unknown: 0, ambiguous: 0, mixedProjects: 0 };
  const hits = new Set<string>(),
    conflicts = new Set<string>();
  for (const { proposed, reference } of origins.values()) {
    if (proposed.size !== 1 || reference.size > 1) {
      sources.ambiguous++;
      continue;
    }
    const [id] = proposed;
    if (!reference.size) sources.unknown++;
    else if (reference.has(id)) {
      sources.hit++;
      hits.add(id);
    } else {
      sources.conflict++;
      conflicts.add(id);
    }
  }
  sources.mixedProjects = [...hits].filter((id) => conflicts.has(id)).length;
  const known = rows.flatMap((p) => {
    const id = actual(p.meeting);
    if (!id) return [];
    return [{ p, id, sources: p.dossiers.get(id)?.sources ?? [] }];
  });
  const histogram = new Map<string, number>();
  for (const id of open) {
    const project = actual(id);
    if (project) histogram.set(project, (histogram.get(project) ?? 0) + 1);
  }
  const sorted = [...histogram.values()].sort((a, b) => b - a);
  // Include equal counts at the boundary to avoid assigning cohorts by ID.
  const leaders = new Set([...histogram.keys()].filter((id) => histogram.get(id)! >= (sorted[2] ?? 1)));
  function coverage(group: typeof known) {
    return {
      records: group.length,
      available: group.filter((x) => x.sources.length).length,
      repeated: group.filter((x) => x.sources.length >= 2).length,
      criteria: group.filter((x) => x.sources.some((s) => s.criteria.length)).length,
      parties: group.filter((x) =>
        x.sources.some((s) => [...s.deliveries, ...s.decisions].some((m) => m.clients.length)),
      ).length,
      implemented: group.filter((x) => x.sources.some((s) => s.deliveries.some((m) => m.decision))).length,
      supported: group.filter((x) => x.p.repeated === x.id).length,
      hit: group.filter((x) => x.p.accepted === x.id).length,
      conflict: group.filter((x) => x.p.accepted && x.p.accepted !== x.id).length,
    };
  }
  const measure = (pick: (p: DossierResult) => string | undefined) => {
    const result = { hit: 0, conflict: 0, unknown: 0, ambiguous: 0, unnamedHit: 0, unnamedConflict: 0 };
    for (const p of rows) {
      const scope = pick(p);
      if (!scope || deny.has(p.meeting + ':' + scope)) continue;
      const id = actual(p.meeting);
      result[id ? (scope === id ? 'hit' : 'conflict') : labels.has(p.meeting) ? 'ambiguous' : 'unknown']++;
      if (id && !p.named.includes(id)) result[id === scope ? 'unnamedHit' : 'unnamedConflict']++;
    }
    return result;
  };
  const byProof = (key: 'owner' | 'client' | 'criterion' | 'linked') =>
    measure((p) => (p.evidence.some((e) => e.scope === p.agreed && e[key]) ? p.agreed : undefined));
  const additions = rows.flatMap((p) =>
    p.accepted && !deny.has(p.meeting + ':' + p.accepted) ? [{ meeting: p.meeting, scope: p.accepted }] : [],
  );
  return {
    after: score(sample, additions),
    open: open.size,
    eligible: rows.length,
    sources,
    projects: histogram.size,
    leaders: leaders.size,
    available: coverage(known),
    leading: coverage(known.filter((t) => leaders.has(t.id))),
    other: coverage(known.filter((t) => !leaders.has(t.id))),
    archives: distinct(rows.flatMap((p) => [...p.dossiers.keys()])).length,
    goal: measure((p) => p.goal),
    execution: measure((p) => p.execution),
    agreed: measure((p) => p.agreed),
    coherent: measure((p) => p.coherent),
    repeated: measure((p) => p.repeated),
    named: measure((p) => (p.coherent && p.named.includes(p.coherent) ? p.coherent : undefined)),
    owner: byProof('owner'),
    client: byProof('client'),
    criterion: byProof('criterion'),
    linked: byProof('linked'),
    witnessed: measure((p) => p.witnessed),
    distinct: measure((p) => p.distinct),
    declared: measure((p) => p.declared),
    accepted: measure((p) => p.accepted),
  };
}

export async function dossierReplay<T extends Score>(
  ws: string,
  index: Inputs[1],
  docs: Inputs[2],
  scopes: Inputs[3],
  deny: Inputs[4],
  roles: Inputs[5],
  refs: Reference[],
  score: (first: boolean, ids: string[], extra: Choice[]) => T,
  judge: Parameters<typeof reviewCriteria>[3],
) {
  let checks = 0,
    rechecked = 0;
  const criteria = await reviewCriteria(ws, docs, index, (xs, mode) => {
    if (mode === 'criterion') checks += xs.length;
    else rechecked += xs.length;
    return judge(xs, mode);
  });
  const model = compileDossiers(ws, index, docs, scopes, deny, roles, criteria);
  const predict = (first: boolean) =>
    index.cards.rows.filter((q) => !score(first, [q.id], []).covered).map((q) => model(q.id, first));
  const arrival = predict(true),
    back = predict(false);
  return (ids: string[]) => ({
    checks,
    rechecked,
    conditions: criteria.size,
    roles: roles.length,
    first: dossierReport(arrival, ids, refs, deny, (sample, extra) => score(true, sample, extra)),
    back: dossierReport(back, ids, refs, deny, (sample, extra) => score(false, sample, extra)),
  });
}

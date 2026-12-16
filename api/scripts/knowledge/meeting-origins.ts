import { discoverScopes, type SubjectClaim } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { scoreRediscovery } from './meeting-discovery.js';

type CatalogEntry = {
  id: string;
  createdAt?: string;
  description?: string | null;
  kind: string;
  status: string;
};
type Prediction = {
  meeting: string;
  named: string[];
  available: string[];
  repeated: string[];
  keys: string[];
};
type Reference = { meetingId: string; scopeId: string; kind: string };
type Score = { covered: number; project: { hit: number; conflict: number } };

// Post-hoc accounting only. Do not feed the reference, today's description or
// this split into candidate selection. Both dates use UTC and six fractional digits.
export function projectOrigins(
  sample: string[],
  docs: { id: string; when: string }[],
  catalog: CatalogEntry[],
  predictions: Prediction[],
  refs: Reference[],
  deny: ReadonlySet<string>,
  score: (id: string) => Score,
) {
  const dates = new Map(docs.map((d) => [d.id, d.when]));
  const projects = new Map(catalog.filter((s) => s.kind === 'project').map((s) => [s.id, s]));
  const cards = new Map(predictions.map((p) => [p.meeting, p]));
  const assignments = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.kind !== 'project' || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const group = assignments.get(r.meetingId) ?? new Set<string>();
    group.add(r.scopeId);
    assignments.set(r.meetingId, group);
  }
  let noReference = 0,
    gapWithoutReference = 0,
    ambiguous = 0,
    gapAmbiguous = 0;
  const labeled = [...new Set(sample)].flatMap((id) => {
    const labels = assignments.get(id);
    const { covered, project } = score(id);
    if (!labels?.size) {
      noReference++;
      if (!covered) gapWithoutReference++;
      return [];
    }
    if (labels.size !== 1) {
      ambiguous++;
      if (!covered) gapAmbiguous++;
      return [];
    }
    const key = [...labels][0];
    const scope = projects.get(key),
      when = dates.get(id);
    const time =
      !when || !scope?.createdAt ? 'unknownTime' : scope.createdAt < when ? 'existing' : 'beforeCreation';
    return [{ time, key, scope, prediction: cards.get(id), covered, project }];
  });
  function summarize(rows: typeof labeled) {
    const evidence = { missing: 0, unlisted: 0, named: 0, repeated: 0, single: 0, description: 0, empty: 0 };
    let hit = 0,
      conflict = 0,
      gap = 0,
      noAction = 0,
      described = 0,
      withExample = 0,
      withTwo = 0;
    const gaps = new Map<string, number>();
    for (const { key, scope, prediction: p, covered, project } of rows) {
      hit += project.hit;
      conflict += project.conflict;
      if (covered) continue;
      gap++;
      gaps.set(key, (gaps.get(key) ?? 0) + 1);
      if (!p?.keys.length) noAction++;
      if (scope?.description?.trim()) described++;
      if (p?.available.includes(key)) withExample++;
      if (p?.repeated.includes(key)) withTwo++;
      if (!p) evidence.missing++;
      else if (scope?.status !== 'active') evidence.unlisted++;
      else if (p.named.includes(key)) evidence.named++;
      else if (p.repeated.includes(key)) evidence.repeated++;
      else if (p.available.includes(key)) evidence.single++;
      else if (scope.description?.trim()) evidence.description++;
      else evidence.empty++;
    }
    const sizes = [...gaps.values()].sort((a, b) => b - a);
    return {
      total: rows.length,
      projects: new Set(rows.map((x) => x.key)).size,
      hit,
      conflict,
      gap,
      gapProjects: gaps.size,
      largestGap: sizes[0] ?? 0,
      topThree: sizes.slice(0, 3).reduce((a, b) => a + b, 0),
      noAction,
      described,
      withExample,
      withTwo,
      evidence,
    };
  }
  return {
    noReference,
    gapWithoutReference,
    ambiguous,
    gapAmbiguous,
    total: summarize(labeled),
    existing: summarize(labeled.filter((r) => r.time === 'existing')),
    beforeCreation: summarize(labeled.filter((r) => r.time === 'beforeCreation')),
    unknownTime: summarize(labeled.filter((r) => r.time === 'unknownTime')),
  };
}

// Freeze one catalogue per interval. The arrival rule itself excludes later
// evidence and simultaneous peers. References are consulted only for scoring.
export function discoverAtArrival(
  ws: string,
  docs: BusinessMeeting[],
  catalog: (BusinessScope & { createdAt?: string })[],
  claims: SubjectClaim[],
  protectedNames: string[],
  refs: Reference[],
  deny: ReadonlySet<string>,
) {
  const windows = new Map<number, Set<string>>();
  const ordered = [...catalog].sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  for (const d of docs) {
    if (!d.when) continue;
    const n = ordered.filter((s) => !s.createdAt || s.createdAt < d.when).length;
    const batch = windows.get(n) ?? new Set<string>();
    batch.add(d.id);
    windows.set(n, batch);
  }
  const proposals = [...windows].flatMap(([n, batch]) => {
    const cutoff = ordered[n]?.createdAt;
    const visible = docs.filter((d) => !cutoff || d.when <= cutoff);
    return discoverScopes(ws, visible, claims, ordered.slice(0, n), protectedNames).arrival.filter(
      (r) => r.kind === 'project' && batch.has(r.meeting),
    );
  });
  const known = refs.filter((r) => r.kind === 'project' && !deny.has(r.meetingId + ':' + r.scopeId));
  const cold = new Set<string>();
  let withLocalClaim = 0,
    withEarlierClaim = 0;
  const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase();
  const when = new Map(docs.map((d) => [d.id, d.when]));
  const projectClaims = claims.filter(
    (c) => c.workspaceId === ws && c.kind === 'project' && c.sourceId && when.get(c.meetingId),
  );
  for (const d of docs) {
    const ids = new Set(known.filter((r) => r.meetingId === d.id).map((r) => r.scopeId));
    const scope = ordered.find((s) => s.kind === 'project' && ids.has(s.id));
    if (!d.when || ids.size !== 1 || !scope?.createdAt || scope.createdAt < d.when) continue;
    cold.add(d.id);
    const names = [scope.name, ...(scope.aliases ?? [])].map(normalize);
    const compatible = projectClaims.filter((c) => names.includes(normalize(c.name)));
    if (compatible.some((c) => c.meetingId === d.id)) withLocalClaim++;
    if (compatible.some((c) => when.get(c.meetingId)! < d.when)) withEarlierClaim++;
  }
  return {
    cold: cold.size,
    withLocalClaim,
    withEarlierClaim,
    proposed: proposals.length,
    ...scoreRediscovery(proposals, catalog, known, deny),
    coldMatched: scoreRediscovery(
      proposals.filter((r) => cold.has(r.meeting)),
      catalog,
      known,
      deny,
    ).matched,
  };
}

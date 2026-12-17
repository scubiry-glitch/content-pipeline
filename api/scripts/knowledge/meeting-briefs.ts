import { routeBriefs, type businessBriefs } from '../../src/modules/meeting-notes/scope/businessBriefs.js';
import type { BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import type { SubjectClaim } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { businessReport } from './meeting-report.js';
import type { Growth } from './meeting-discovery.js';
export function briefReport(
  ws: string,
  ids: string[],
  rows: Awaited<ReturnType<typeof businessBriefs>>,
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  reserved: string[],
  claims: SubjectClaim[],
  ranks: Map<string, string>,
  first: boolean,
  base: { meeting: string; scope: string }[],
  groups: Growth,
  report: ReturnType<typeof businessReport>,
  known: ReadonlySet<string>,
) {
  const prior = (sample: string[]) => report(sample, first, base, ranks, groups);
  const missing = new Set(ids.filter((id) => !prior([id]).covered));
  const result = routeBriefs(ws, rows, catalog, deny, protectedNames, claims, ranks, first);
  const additions = result.links.filter((t) => missing.has(t.meeting));
  const blocked = new Set(reserved.map((n) => n.normalize('NFKC').toLowerCase().trim()));
  const fresh = result.groups.filter(
    (t) =>
      missing.has(t.meeting) &&
      !blocked.has(t.name) &&
      !additions.some(
        (l) =>
          l.meeting === t.meeting &&
          t.kind === 'project' &&
          catalog.some((s) => s.id === l.scope && s.kind === 'project'),
      ),
  );
  const score = (sample: string[]) =>
    report(sample, first, [...base, ...additions], ranks, [...groups, ...fresh]);
  const measure = (sample: string[]) => {
    const visible = new Set(sample);
    const docs = rows.filter((t) => visible.has(t.doc.id));
    const after = score(sample),
      before = prior(sample);
    const count = (set: Set<string>) => sample.filter((s) => set.has(s)).length;
    return {
      total: sample.length,
      read: docs.length,
      work: docs.filter((t) => t.work).length,
      delivery: docs.filter((t) => t.delivery).length,
      subject: docs.filter((t) => t.party || t.project).length,
      knownSubject: count(result.recognized),
      jointEvidence: count(result.review),
      repeatedTerm: count(result.recurring),
      action: count(result.confirmed),
      added: after.covered - before.covered,
      newGroups: new Set(fresh.filter((t) => visible.has(t.meeting)).map((t) => t.id)).size,
      projectHit: after.project.hit - before.project.hit,
      projectConflict: after.project.conflict - before.project.conflict,
      projectUnknown: after.project.unverified - before.project.unverified,
      clientHit: after.clientMatch - before.clientMatch,
      clientDifferent: after.clientOther - before.clientOther,
      clientUnknown: after.clientUnknown - before.clientUnknown,
    };
  };
  return {
    score,
    stats: {
      all: measure(ids),
      missing: measure([...missing]),
      noReference: measure([...missing].filter((t) => !known.has(t))),
    },
  };
}

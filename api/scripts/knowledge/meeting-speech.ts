import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import type { SpokenLink } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import type { businessReport } from './meeting-report.js';
import type { Growth } from './meeting-discovery.js';

export function speechReport(
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  base: { meeting: string; scope: string }[],
  groups: Growth,
  ranks: Map<string, string>,
  first: boolean,
  report: ReturnType<typeof businessReport>,
  links: SpokenLink[],
  known: ReadonlySet<string>,
) {
  const prior = (ids: string[]) => report(ids, first, base, ranks, groups);
  const visible = new Set(docs.map((d) => d.id));
  const parties = new Set(
    catalog.filter((s) => s.kind === 'client' && s.status === 'active').map((s) => s.id),
  );
  const added = links.filter(
    (l) =>
      visible.has(l.meeting) &&
      parties.has(l.scope) &&
      !deny.has(l.meeting + ':' + l.scope) &&
      prior([l.meeting]).covered === 0,
  );
  const score = (ids: string[], strict: boolean) =>
    report(ids, first, [...base, ...added.filter((l) => !strict || l.corroboratedTerm)], ranks, groups);
  function compare(rows: BusinessMeeting[]) {
    const ids = rows.map((d) => d.id);
    const before = prior(ids),
      after = score(ids, false),
      strict = score(ids, true);
    return {
      total: ids.length,
      before: before.covered,
      after: after.covered,
      strict: strict.covered,
      hit: after.clientMatch - before.clientMatch,
      different: after.clientOther - before.clientOther,
      unknown: after.clientUnknown - before.clientUnknown,
    };
  }
  return {
    score,
    stats: {
      all: compare(docs),
      legacy: compare(docs.filter((m) => !m.nodes.some((t) => t.originalAction))),
      noAction: compare(
        docs.filter((m) => !m.nodes.some((t) => ['mn.decision', 'mn.commitment'].includes(t.kind))),
      ),
      noReference: compare(docs.filter((d) => !known.has(d.id))),
    },
  };
}

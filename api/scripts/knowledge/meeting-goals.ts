import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import type { goalContinuity } from '../../src/modules/meeting-notes/scope/goalContinuity.js';
import { spokenDirectory, type SpokenLink } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import type { businessReport } from './meeting-report.js';
import type { Growth } from './meeting-discovery.js';

type Reference = { meetingId: string; scopeId: string; kind: string };
type Link = { meeting: string; scope: string };
export function goalReport(
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  base: Link[],
  groups: Growth,
  ranks: Map<string, string>,
  first: boolean,
  report: ReturnType<typeof businessReport>,
  links: ReturnType<typeof goalContinuity>,
  refs: Reference[],
  protectedNames: string[],
  speech: SpokenLink[],
  cases: Link[] = [],
) {
  const prior = (ids: string[]) => report(ids, first, base, ranks, groups);
  const ids = docs.map((m) => m.id);
  const added = links.filter((t) => !deny.has(t.meeting + ':' + t.scope) && prior([t.meeting]).covered === 0);
  const score = (sample: string[], wide = false) =>
    report(sample, first, [...base, ...added.filter((t) => wide || t.reason !== 'objective')], ranks, groups);
  const incremental = speech.filter(
    (l) => l.corroboratedTerm && score([l.meeting]).covered === 0 && !deny.has(l.meeting + ':' + l.scope),
  );
  const combined = (sample: string[], extra: Link[] = []) =>
    report(
      sample,
      first,
      [...base, ...added.filter((t) => t.reason !== 'objective'), ...incremental, ...extra],
      ranks,
      groups,
    );
  const extra = cases.filter(
    (l) =>
      ids.includes(l.meeting) &&
      !deny.has(l.meeting + ':' + l.scope) &&
      catalog.some((s) => s.id === l.scope && s.kind === 'client' && s.status === 'active') &&
      combined([l.meeting]).covered === 0,
  );
  const reviewed = (sample: string[]) => combined(sample, extra);
  const delta = (sample: string[]) => {
    const before = combined(sample),
      after = reviewed(sample);
    return {
      total: sample.length,
      before: before.covered,
      after: after.covered,
      hit: after.clientMatch - before.clientMatch,
      different: after.clientOther - before.clientOther,
      unknown: after.clientUnknown - before.clientUnknown,
    };
  };
  const remaining = docs.filter((m) => score([m.id]).covered === 0);
  const directory = (['project', 'client'] as const).flatMap(
    (k) => spokenDirectory(catalog, protectedNames, k).parties,
  );
  const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
  // Join historical labels only here, after predictions have been frozen.
  const gaps = remaining.map((d) => {
    const actual = refs.filter((r) => r.meetingId === d.id && !deny.has(d.id + ':' + r.scopeId));
    const active = directory.filter((t) => actual.some((r) => r.scopeId === t.s.id));
    const body = norm(d.text);
    const names = active.filter((t) => t.locate(body));
    const actions = d.nodes.filter((n) => n.sourceText && ['mn.decision', 'mn.commitment'].includes(n.kind));
    const focus = [...d.goals, d.title, ...actions.map((t) => t.sourceText!)].map(norm);
    return {
      actual,
      names,
      actions,
      focused: names.some((t) => focus.some(t.locate)),
      canonical: active.some((t) => body.includes(norm(t.s.name))),
    };
  });
  const before = prior(ids),
    after = score(ids);
  return {
    score,
    combined,
    reviewed,
    stats: {
      cases: {
        eligible: cases.length,
        all: delta(ids),
        withoutAction: delta(
          docs
            .filter(
              (d) => !d.nodes.some((n) => ['mn.decision', 'mn.commitment'].includes(n.kind) && n.sourceText),
            )
            .map((d) => d.id),
        ),
      },
      proposals: links.length,
      fromSameActor: links.filter((t) => t.sameActor).length,
      byDecision: links.filter((t) => t.reason === 'decision').length,
      newlyCovered: after.covered - before.covered,
      projectHit: after.project.hit - before.project.hit,
      projectConflict: after.project.conflict - before.project.conflict,
      clientHit: after.clientMatch - before.clientMatch,
      clientDifferent: after.clientOther - before.clientOther,
      clientUnknown: after.clientUnknown - before.clientUnknown,
      remaining: {
        count: gaps.length,
        noReference: gaps.filter((t) => !t.actual.length).length,
        absent: gaps.filter((t) => t.actual.length && !t.names.length).length,
        onlyAlias: gaps.filter((t) => t.names.length && !t.canonical).length,
        canonical: gaps.filter((t) => t.canonical && t.names.length).length,
        focused: gaps.filter((t) => t.focused).length,
        withoutAction: gaps.filter((t) => !t.actions.length).length,
      },
    },
  };
}

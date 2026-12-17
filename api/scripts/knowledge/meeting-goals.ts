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
  verdicts?: import('../../src/modules/meeting-notes/scope/attribution.js').Verdict[],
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
  const withCards = (
    sample: string[],
    rows: ReturnType<
      typeof import('../../src/modules/meeting-notes/scope/projectCards.js').applyProjectCards
    >,
    definitions: import('./meeting-definitions.js').Results = [],
    worklines: import('./meeting-worklines.js').Worklines = [],
    roles: Link[] = [],
    progress: Link[] = [],
  ) => {
    const additions = rows.flatMap((row) => {
      const scope = row.supported;
      if (
        !scope ||
        row.named.length !== 1 ||
        row.named[0] !== scope ||
        new Set(row.sources).size < 2 ||
        !row.keys.length ||
        !sample.includes(row.meeting) ||
        !ids.includes(row.meeting) ||
        deny.has(row.meeting + ':' + scope) ||
        !catalog.some((s) => s.id === scope && s.status === 'active' && s.kind === 'project') ||
        reviewed([row.meeting]).meetingsWithProject
      )
        return [];
      return [{ meeting: row.meeting, scope }];
    });
    const candidates = [
      ...definitions.map((r) => ({
        meeting: r.meeting,
        accepted: r.accepted,
        supported: r.evidence.length === 2,
      })),
      ...worklines.map((r) => ({
        meeting: r.meeting,
        accepted: r.accepted,
        supported: r.lines.some(
          (l) =>
            l.scope === r.accepted &&
            l.repeated &&
            new Set(l.sources.filter((s) => s.scope === l.scope).map((s) => s.family)).size >= 2,
        ),
      })),
    ];
    for (const r of candidates) {
      const scope = r.accepted;
      if (
        !scope ||
        !sample.includes(r.meeting) ||
        !ids.includes(r.meeting) ||
        !r.supported ||
        deny.has(r.meeting + ':' + scope) ||
        additions.some((t) => t.meeting === r.meeting) ||
        !catalog.some((s) => s.id === scope && s.kind === 'project' && s.status === 'active') ||
        reviewed([r.meeting]).meetingsWithProject
      )
        continue;
      additions.push({ meeting: r.meeting, scope });
    }
    const clients = roles.filter(
      (l) =>
        sample.includes(l.meeting) &&
        ids.includes(l.meeting) &&
        !deny.has(l.meeting + ':' + l.scope) &&
        catalog.some((s) => s.id === l.scope && s.kind === 'client' && s.status === 'active'),
    );
    const existing = [...extra, ...additions, ...clients];
    const approved = progress.filter(
      (l) =>
        sample.includes(l.meeting) &&
        ids.includes(l.meeting) &&
        !deny.has(l.meeting + ':' + l.scope) &&
        catalog.some((s) => s.kind === 'project' && s.status === 'active' && s.id === l.scope) &&
        !combined([l.meeting], existing).covered &&
        !progress.some((t) => t.meeting === l.meeting && t.scope !== l.scope),
    );
    const unique = new Map(approved.map((l) => [l.meeting, l]));
    return combined(sample, [...existing, ...unique.values()]);
  };
  const open = new Set(verdicts ? ids.filter((id) => !reviewed([id]).covered) : []);
  const attribution = (sample: string[]) => {
    const current = reviewed(sample);
    const modes = ['action', 'raw', 'both', 'named', 'grounded', 'paired', 'linked', 'direct'] as const;
    return Object.fromEntries(
      modes.map((mode) => {
        const proposals = (verdicts ?? []).flatMap((v) => {
          const scope = v[mode];
          if (
            !scope ||
            !sample.includes(v.meeting) ||
            deny.has(v.meeting + ':' + scope) ||
            !catalog.some((s) => s.id === scope && s.status === 'active')
          )
            return [];
          return [{ meeting: v.meeting, scope }];
        });
        const extraOpen = proposals.filter((p) => open.has(p.meeting));
        const r = combined(sample, [...extra, ...extraOpen]);
        const counts = (rows: Link[]) => {
          const totals = { match: 0, different: 0, unknown: 0 };
          for (const p of rows) {
            const kind = catalog.find((s) => s.id === p.scope)!.kind;
            const actual = refs.filter(
              (t) => t.meetingId === p.meeting && t.kind === kind && !deny.has(p.meeting + ':' + t.scopeId),
            );
            totals[
              !actual.length ? 'unknown' : actual.some((t) => t.scopeId === p.scope) ? 'match' : 'different'
            ]++;
          }
          return totals;
        };
        return [
          mode,
          {
            selected: counts(proposals),
            added: counts(extraOpen),
            covered: r.covered,
            families: r.familiesCovered,
            project: r.project,
            client: [
              r.clientMatch - current.clientMatch,
              r.clientOther - current.clientOther,
              r.clientUnknown - current.clientUnknown,
            ],
          },
        ];
      }),
    );
  };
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
    withCards,
    attribution,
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

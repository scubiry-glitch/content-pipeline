import { scopeCoverage, scoreProject } from './meeting-history.js';
import type { Growth } from './meeting-discovery.js';
import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import type { planTags } from '../../src/modules/meeting-notes/scope/autoScope.js';
type Reference = { meetingId: string; scopeId: string; kind: string; boundAt: string };
type Ranking = ReadonlyMap<string, { scopeId: string } | undefined>;
export function businessReport(
  docs: BusinessMeeting[],
  scopes: BusinessScope[],
  refs: Reference[],
  history: Reference[],
  ranked: Ranking,
  cold: Ranking,
  legacyTags: (id: string, first: boolean) => ReturnType<typeof planTags>,
) {
  const norm = (t: string) => t.normalize('NFKC').trim().toLowerCase();
  return function report(
    sample: string[],
    first: boolean,
    choices: { meeting: string; scope: string }[],
    ranks?: Map<string, string>,
    discovered?: Growth,
  ) {
    const project = { hit: 0, miss: 0, conflict: 0, ambiguous: 0, unknown: 0, unverified: 0, excluded: 0 };
    let meetingsWithProject = 0;
    let sameClientMeetings = 0,
      differentClientMeetings = 0,
      top = 0,
      clientMatch = 0,
      clientOther = 0,
      clientUnknown = 0,
      linked = 0,
      linkedPrior = 0;
    const covered: string[] = [];
    const fresh: Growth = [];
    const gained = new Set<string>();
    const families = new Set<string>();
    const reached = new Set<string>();
    for (const id of sample) {
      const m = docs.find((t) => t.id === id)!;
      const earlier = docs.filter(
        (p) =>
          p.when && p.when < m.when && m.links.has(p.id) && (p.family ?? p.text) !== (m.family ?? m.text),
      );
      if (earlier.length) linked++;
      if (
        earlier.some((p) =>
          history.some((h) => h.kind === 'project' && h.meetingId === p.id && h.boundAt < m.when),
        )
      )
        linkedPrior++;
      const tags = legacyTags(id, first);
      const own = choices.filter((t) => t.meeting === id).map((t) => scopes.find((s) => s.id === t.scope)!);
      const planned = [
        ...tags,
        ...own.filter((t) => t.kind === 'client' || !tags.some((l) => l.kind === 'project')),
      ];
      if (discovered) {
        const additions = discovered.filter(
          (r) =>
            r.meeting === id &&
            !planned.some(
              (t) => t.kind === r.kind && (t.kind === 'project' || norm(r.name) === norm(t.name)),
            ),
        );
        if (!planned.length && additions.length) gained.add(id);
        fresh.push(...additions);
        for (const r of additions) planned.push({ kind: r.kind, id: r.id, name: r.name, meetings: [id] });
      }
      if (planned.some((t) => t.kind === 'project')) meetingsWithProject++;
      const key = m.family ?? m.id;
      families.add(key);
      if (planned.length) {
        covered.push(id);
        reached.add(key);
      }
      const actual = refs.filter((t) => t.meetingId === id);
      project[
        scoreProject(
          actual.filter((t) => t.kind === 'project').map((t) => t.scopeId),
          planned.filter((t) => t.kind === 'project').map((t) => t.id),
        )
      ]++;
      const rank = (first ? ranked : cold).get(id);
      if (actual.some((t) => t.kind === 'project' && t.scopeId === (ranks ? ranks.get(id) : rank?.scopeId)))
        top++;
      const clients = actual.filter((t) => t.kind === 'client');
      const proposedClients = planned.filter((t) => t.kind === 'client');
      if (proposedClients.length && clients.length) {
        if (proposedClients.some((t) => clients.some((a) => a.scopeId === t.id))) sameClientMeetings++;
        else differentClientMeetings++;
      }
      for (const scope of new Set(planned.filter((t) => t.kind === 'client').map((t) => t.id))) {
        if (!clients.length) clientUnknown++;
        else if (clients.some((t) => t.scopeId === scope)) clientMatch++;
        else clientOther++;
      }
    }
    return {
      ...scopeCoverage(sample, [covered]),
      ...(families.size < sample.length ? { families: families.size, familiesCovered: reached.size } : {}),
      ...(discovered
        ? {
            growth: {
              projectGroups: new Set(fresh.filter((r) => r.kind === 'project').map((r) => r.id)).size,
              clientGroups: new Set(fresh.filter((r) => r.kind === 'client').map((r) => r.id)).size,
              projectLinks: fresh.filter((r) => r.kind === 'project').length,
              clientLinks: fresh.filter((r) => r.kind === 'client').length,
              extraMeetings: gained.size,
            },
          }
        : {}),
      project,
      top,
      meetingsWithProject,
      sameClientMeetings,
      differentClientMeetings,
      clientMatch,
      clientOther,
      clientUnknown,
      linked,
      linkedPrior,
    };
  };
}

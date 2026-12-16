import { developSubjects, type MeetingClue } from '../../src/modules/meeting-notes/scope/subjectGrowth.js';
import { planTags } from '../../src/modules/meeting-notes/scope/autoScope.js';
import type { BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { scoreProject } from './meeting-history.js';

type Subject = Parameters<typeof developSubjects>[2][number] & { createdAt: string };
type Meeting = MeetingClue & { family?: string };
type Ref = { meetingId: string; scopeId: string; kind: string };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// Replay the automatic classifier with the directory available before each
// arrival. New groups are a separate prediction even if a later name matches.
export function arrivalCatalog(
  ws: string,
  input: Meeting[],
  catalog: (BusinessScope & { createdAt?: string })[],
  registered: Subject[],
  agendas: Map<string, string[]>,
  deny: ReadonlySet<string>,
  refs: Ref[],
  banned: (s: { name: string; kind: string }) => boolean,
  coverage?: { first: Set<string>; back: Set<string> },
  proposals?: {
    first: import('./meeting-stack.js').Proposal[];
    back: import('./meeting-stack.js').Proposal[];
    isolated?: import('./meeting-stack.js').Proposal[];
  },
) {
  if (!ws) throw Error('missing workspace');
  const result = {
    total: input.length,
    emptyDirectory: 0,
    noProjects: 0,
    noClients: 0,
    covered: 0,
    existing: 0,
    discoveryOnly: 0,
    project: { hit: 0, miss: 0, conflict: 0, ambiguous: 0, unknown: 0, unverified: 0, excluded: 0 },
    created: { project: 0, client: 0, matched: 0, other: 0, noReference: 0, unresolved: 0 },
  };
  const family = (m: Meeting) => m.family ?? m.id;
  const full = coverage ? planTags(input, developSubjects(ws, input, registered), catalog, [], agendas) : [];
  for (const q of input) {
    const when = q.ingestedAt ?? '';
    if (proposals?.isolated) {
      const tags = planTags([q], [], catalog, [], new Map([[q.id, agendas.get(q.id) ?? []]]));
      for (const t of tags)
        if (t.id && t.kind === 'project' && !banned(t) && !deny.has(q.id + ':' + t.id))
          proposals.isolated.push({ meeting: q.id, scope: t.id });
    }
    const earlier = input.filter((m) => m.ingestedAt && m.ingestedAt < when && family(m) !== family(q));
    const prefix = [...earlier, q];
    const available = catalog.filter((s) => s.createdAt && s.createdAt < when);
    const active = available.filter((s) => s.status === 'active');
    if (!active.length) result.emptyDirectory++;
    if (!active.some((s) => s.kind === 'project')) result.noProjects++;
    if (!active.some((s) => s.kind === 'client')) result.noClients++;
    const profiles = developSubjects(
      ws,
      prefix,
      registered.filter((s) => s.createdAt && s.createdAt < when),
    );
    const current = new Set(prefix.map((m) => m.id));
    const tags = planTags(
      prefix,
      profiles,
      available,
      [],
      new Map([...agendas].filter(([id]) => current.has(id))),
    )
      .filter((t) => !!when && t.meetings.includes(q.id) && !banned(t))
      .filter((t) => (t.id ? !deny.has(q.id + ':' + t.id) : earlier.some((m) => t.meetings.includes(m.id))));
    const known = tags.filter((t) => t.id);
    const novel = tags.filter((t) => !t.id);
    // Check all current aliases for explicit exclusions without supplying them
    // to the classifier as positive evidence.
    const lookup = (t: (typeof tags)[number]) =>
      catalog.filter(
        (s) => s.kind === t.kind && [s.name, ...(s.aliases ?? [])].some((n) => norm(n) === norm(t.name)),
      );
    const safe = novel.filter(
      (t) => !lookup(t).some((s) => s.status !== 'active' || deny.has(q.id + ':' + s.id)),
    );
    const emit = (t: (typeof tags)[number]) =>
      t.id ? { meeting: q.id, scope: t.id } : { meeting: q.id, kind: t.kind, name: t.name };
    if (known.length || safe.length) {
      proposals?.first.push(...[...known, ...safe].map(emit));
      result.covered++;
      coverage?.first.add(q.id);
    }
    if (coverage) {
      const back = full.filter(
        (t) =>
          t.meetings.includes(q.id) &&
          !banned(t) &&
          (t.id
            ? !deny.has(q.id + ':' + t.id)
            : input.some((o) => family(o) !== family(q) && t.meetings.includes(o.id)) &&
              !lookup(t).some((s) => s.status !== 'active' || deny.has(q.id + ':' + s.id))),
      );
      if (back.length) coverage.back.add(q.id);
      proposals?.back.push(...back.map(emit));
    }
    if (known.length) result.existing++;
    else if (safe.length) result.discoveryOnly++;
    const actual = refs.filter((t) => t.meetingId === q.id);
    result.project[
      scoreProject(
        actual.filter((t) => t.kind === 'project').map((t) => t.scopeId),
        known.filter((t) => t.kind === 'project').map((t) => t.id),
      )
    ]++;
    for (const t of safe) {
      result.created[t.kind]++;
      const matches = lookup(t);
      const check = actual.filter((r) => r.kind === t.kind);
      if (!check.length) result.created.noReference++;
      else if (matches.length !== 1) result.created.unresolved++;
      else if (check.some((r) => r.scopeId === matches[0].id)) result.created.matched++;
      else result.created.other++;
    }
  }
  return result;
}

import { developSubjects, type MeetingClue } from '../../src/modules/meeting-notes/scope/subjectGrowth.js';
import { completeProjects } from '../../src/modules/meeting-notes/scope/projectProof.js';
import { planTags } from '../../src/modules/meeting-notes/scope/autoScope.js';
import type { BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { scoreProject } from './meeting-history.js';
import type { DeliveryIndex } from '../../src/modules/meeting-notes/scope/deliveryScopes.js';

type Subject = Parameters<typeof developSubjects>[2][number] & { createdAt: string };
export type EvidenceClock = {
  originalClients?: ReturnType<typeof planTags>;
  firstClients?: ReturnType<typeof planTags>;
  projectChoices?: { first: ReadonlyMap<string, string>; back: ReadonlyMap<string, string> };
  initialTitles?: ReadonlyMap<string, string>;
  deliveryPolicy?: import('../../src/modules/meeting-notes/scope/deliveryGrowth.js').DeliveryPolicy;
  firstDelivery?: DeliveryIndex;
  backDelivery?: DeliveryIndex;
  finished: ReadonlyMap<string, string>;
  namesAt: ReadonlyMap<string, string>;
  agendas: {
    workspace?: string;
    members?: string[];
    meeting: string;
    at: string;
    title: string;
    runId?: string | null;
  }[];
};
type Meeting = MeetingClue & { family?: string };
type Ref = { meetingId: string; scopeId: string; kind: string };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// Older read-only snapshots predate the event ledger. Keep current manual
// locks and rejected suggestions as vetoes without inventing old exclusions.
export async function replayDeliveryPolicy(
  db: import('../../src/modules/meeting-notes/scope/suggestRepository.js').SuggestDb,
  workspace: string,
  hasEvents: boolean,
  deny: ReadonlySet<string>,
  families: ReadonlyMap<string, string>,
  refs: Ref[],
): Promise<NonNullable<EvidenceClock['deliveryPolicy']>> {
  const { readDeliveryPolicy, readReservations } = await import(
    '../../src/modules/meeting-notes/scope/deliveryGrowth.js'
  );
  if (hasEvents) return readDeliveryPolicy(db, workspace);
  return {
    workspace,
    families,
    deny,
    reservations: await readReservations(db, workspace),
    manualProjects: new Map(refs.filter((r) => r.kind === 'project').map((r) => [r.meetingId, r.scopeId])),
  };
}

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
    isolatedFirst?: import('./meeting-stack.js').Proposal[];
  },
  clock?: EvidenceClock,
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
  const policy =
    clock?.deliveryPolicy?.workspace === ws
      ? {
          ...clock.deliveryPolicy,
          families: new Map([
            ...clock.deliveryPolicy.families,
            ...input.flatMap((d) => (d.family && d.family !== d.id ? [[d.id, d.family] as const] : [])),
          ]),
        }
      : undefined;
  let full = coverage
    ? planTags(
        input,
        developSubjects(ws, input, registered),
        catalog,
        [],
        agendas,
        undefined,
        clock?.backDelivery,
        policy,
      )
    : [];
  if (coverage && policy && clock?.projectChoices)
    full = completeProjects(
      full,
      input,
      catalog,
      agendas,
      clock.backDelivery,
      policy,
      clock.projectChoices.back,
    );
  if (coverage && policy && clock?.originalClients?.length) {
    const occupied = new Set(full.flatMap(t => t.meetings));
    for (const tag of clock.originalClients) {
      const meetings = tag.meetings.filter(id => !occupied.has(id));
      if (meetings.length) full.push({ ...tag, meetings });
    }
  }
  const timedAgendas = new Map<string, EvidenceClock['agendas']>();
  for (const row of clock?.agendas ?? []) {
    const list = timedAgendas.get(row.meeting) ?? [];
    list.push(row);
    timedAgendas.set(row.meeting, list);
  }
  for (const q of input) {
    const when = q.ingestedAt ?? '';
    const earlier = input.filter((m) => m.ingestedAt && m.ingestedAt < when && family(m) !== family(q));
    // Keep the arrival cutoff for other meetings and the directory. The first successful
    // analysis bounds which derived facts could have reached the trigger, even for the prefix.
    const at = clock?.finished.get(q.id);
    const canRun = !clock || !!(when && at && when <= at);
    const prefix = [...earlier, q].map((m) => {
      if (!clock) return m;
      const recorded = clock.namesAt.get(m.id);
      return {
        ...m,
        title: clock.initialTitles?.get(m.id) ?? m.title,
        names: recorded && at && recorded <= at ? m.names : [],
      };
    });
    const available = catalog.filter((s) => s.createdAt && s.createdAt < when);
    const agendaAt = (id: string) =>
      clock
        ? (timedAgendas.get(id) ?? []).filter((a) => a.at && at && a.at <= at).map((a) => a.title)
        : (agendas.get(id) ?? []);
    const single = (m: Meeting, directory: typeof catalog, titles: string[]) =>
      planTags([m], [], directory, [], new Map([[m.id, titles]]))
        .filter((t) => t.id && t.kind === 'project' && !banned(t) && !deny.has(m.id + ':' + t.id))
        .map((t) => ({ meeting: m.id, scope: t.id! }));
    proposals?.isolated?.push(...single(q, catalog, agendas.get(q.id) ?? []));
    if (canRun)
      proposals?.isolatedFirst?.push(...single(prefix[prefix.length - 1], available, agendaAt(q.id)));
    const active = available.filter((s) => s.status === 'active');
    if (!active.length) result.emptyDirectory++;
    if (!active.some((s) => s.kind === 'project')) result.noProjects++;
    if (!active.some((s) => s.kind === 'client')) result.noClients++;
    const profiles = !canRun
      ? []
      : developSubjects(
          ws,
          prefix,
          registered.filter((s) => s.createdAt && s.createdAt < when),
        );
    const delivery = clock?.firstDelivery?.get(q.id);
    const reservations = policy?.reservations.map((x) => {
      if (!x.owner || !x.registeredAt || x.registeredAt <= when) return x;
      const s = catalog.find((s) => s.id === x.owner);
      if (
        !s ||
        x.alias || x.person ||
        (s.kind === 'project' && (x.role !== 'project' || s.commissionKey)) ||
        (x.role && x.role !== s.kind) ||
        s.name !== x.name ||
        s.status !== 'active' ||
        !s.createdAt ||
        s.createdAt <= when
      )
        return x;
      return { ...x, future: true };
    });
    const availableDelivery: DeliveryIndex | undefined =
      delivery && policy && at
        ? new Map(
            prefix.flatMap((m) => {
              const row = clock?.firstDelivery?.get(m.id);
              if (!row) return [];
              if (row.registered || row.owners?.length || row.series?.length || row.company?.length || row.participants?.length) {
                const registered = row.registered && row.registered.at <= at ? row.registered : undefined;
                const participants = (row.participants ?? []).filter((p) => p.at && p.at <= at);
                const company = (row.company ?? []).filter((p) => p.at && p.at <= at);
                const owners = (row.owners ?? []).filter((p) => p.at && p.at <= at);
                const series = (row.series ?? []).filter((p) => p.at && p.at <= at);
                if (row.proofs?.every((p) => p.at && p.at <= at))
                  return [[m.id, { ...row, owners, series, company, participants, registered }] as const];
                return registered || owners.length || series.length || company.length || participants.length
                  ? [
                      [
                        m.id,
                        { clients: [] as string[], projects: [] as string[], owners, series, company, participants, registered },
                      ] as const,
                    ]
                  : [];
              }
              return row.proofs?.every((p) => p.at && p.at <= at) ? [[m.id, row] as const] : [];
            }),
          )
        : delivery
          ? new Map([[q.id, delivery]])
          : undefined;
    const eligiblePolicy = policy && at && reservations ? { ...policy, reservations, cutoff: at } : undefined;
    const eligibleAgendas = new Map(prefix.map((d) => [d.id, agendaAt(d.id)]));
    let draft = canRun
      ? planTags(
          prefix,
          profiles,
          available,
          [],
          eligibleAgendas,
          undefined,
          availableDelivery,
          eligiblePolicy,
        )
      : [];
    if (canRun && eligiblePolicy && clock?.projectChoices?.first.has(q.id)) {
      draft = completeProjects(
        draft,
        [prefix[prefix.length - 1]],
        available,
        eligibleAgendas,
        availableDelivery,
        eligiblePolicy,
        clock.projectChoices.first,
      );
    }
    // A registered client can fill a blank from its own first-run evidence.
    // Never lift a current backfill tag into the first prediction.
    if (canRun && eligiblePolicy && !draft.some(t => t.meetings.includes(q.id))) {
      const extra = clock?.firstClients?.filter(t => t.kind === 'client' && t.id &&
        t.meetings.includes(q.id) && active.some(s => s.kind === 'client' && s.id === t.id));
      if (extra?.length === 1) draft.push(extra[0]);
    }
    const tags = draft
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

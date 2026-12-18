import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { freezeStack, type Layer } from './meeting-stack.js';

type Attendee = { workspace: string; meeting: string; person: string; at: string | null; dated?: boolean; linked?: boolean };
type Fact = {
  workspaceId: string;
  meetingId: string;
  entityType: string;
  subject: string;
  subjectEntityId: string | null;
  quote: string;
};
type Source = Parameters<typeof freezeStack>[0];
type Doc = Source['docs'][number] & {
  text: string;
  nodes: { actor?: string; kind: string; originalAction?: boolean; quote?: string }[];
};
type Input = Omit<Source, 'docs'> & { docs: Doc[] };
type Project = { kind: 'project'; id: string; novel: false };
const clean = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
export async function readAttendees(db: SuggestDb, ws: string, ids: string[], audit = false) {
  if (!ws || !ids.length) return [];
  const { rows } = await db.query(
    `SELECT a.workspace_id::text AS workspace,a.id AS meeting,p.id::text AS person,
 to_char(b.confirmed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 ${audit ? `,p.created_at<=b.confirmed_at AS dated,
  (b.metadata#>>'{identityEvidence,personId}'=p.id::text
   AND b.metadata#>>'{identityEvidence,sourceHash}'=encode(sha256(convert_to(a.content,'UTF8')),'hex')
   AND jsonb_typeof(b.metadata#>'{identityEvidence,lines}')='array'
   AND b.metadata#>'{identityEvidence,lines}'<>'[]'::jsonb) AS linked` : ''}
 FROM mn_meeting_participants b JOIN assets a ON a.workspace_id=$1 AND a.id=b.meeting_id
 JOIN mn_people p ON p.workspace_id=$1 AND b.confirmed_person_id=p.id
 WHERE b.status='confirmed' AND a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE
 AND a.is_hidden IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 AND p.metadata->>'is_person' IS DISTINCT FROM 'false'
 AND coalesce(p.metadata->>'person_kind','person')='person'`,
    [ws, ids],
  );
  return rows as Attendee[];
}

export function relationSubjects(input: Input, people: Attendee[], facts: Fact[]) {
  const docs = input.docs.filter((d) => d.workspace === input.workspace);
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const meetings = docs.map((d) => {
    const body = clean(d.text);
    const persons = people.filter((t) => t.workspace === input.workspace && t.meeting === d.id && t.person);
    const orgs = facts.filter(
      (t) =>
        t.workspaceId === input.workspace &&
        t.meetingId === d.id &&
        ['company', 'organization'].includes(t.entityType) &&
        t.subjectEntityId &&
        clean(t.subject) &&
        clean(t.quote).includes(clean(t.subject)) &&
        body.includes(clean(t.quote)),
    );
    const actors = d.nodes.filter(
      (n) =>
        n.actor &&
        n.kind === 'mn.commitment' &&
        n.originalAction &&
        n.quote &&
        clean(n.quote) &&
        body.includes(clean(n.quote)),
    );
    return {
      d,
      body,
      persons,
      roster: new Set(persons.map((t) => t.person)),
      orgs: new Set(orgs.map((t) => t.subjectEntityId!)),
      actors: new Set(actors.map((n) => n.actor!)),
      family: families.get(d.id)!,
    };
  });

  return { docs, families, meetings };
}

export function relationReport(
  input: Input,
  people: Attendee[],
  facts: Fact[],
  first: boolean,
  layers: Layer[],
  operatorOnly = false,
) {
  const { score, refs, active, guarded, admitted, kept } = freezeStack(input, layers, first);
  const { docs, families, meetings: subjects } = relationSubjects(input, people, facts);
  const meetings = subjects.map((subject) => ({
    ...subject,
    labels: refs.filter(
      (t) =>
        t.kind === 'project' && t.meetingId === subject.d.id && t.boundAt && (!operatorOnly || t.confirmed),
    ),
  }));
  type Entry = (typeof meetings)[number];
  const views = [
    'attendees',
    'actors',
    'organizations',
    'joint',
    'combined',
    'corroborated',
    'without',
    'earlyPeople',
    'early',
    'team',
  ] as const;
  type View = (typeof views)[number];
  const maps = new Map(views.map((v) => [v, new Map<string, Project[]>()]));
  const popular = new Map<string, string>();
  const signals = { attendees: 0, actors: 0, organizations: 0, both: 0 };
  for (const target of meetings) {
    const { d } = target;
    if (first && !d.when) continue;
    const attendees = (m: Entry) =>
      new Set(m.persons.filter((p) => !first || (p.at && p.at < d.when)).map((t) => t.person));
    const persons = attendees(target);
    if (persons.size) signals.attendees++;
    if (target.actors.size) signals.actors++;
    if (target.orgs.size) signals.organizations++;
    if (target.orgs.size && persons.size) signals.both++;
    const byFamily = new Map<string, { source: Entry; project: string } | null>();
    for (const source of meetings) {
      if (
        source.family === target.family ||
        !source.body ||
        !source.d.when ||
        (first && source.d.when >= d.when)
      )
        continue;
      const ids = new Set(source.labels.filter((t) => !first || t.boundAt! < d.when).map((t) => t.scopeId));
      if (!ids.size) continue;
      const [project] = ids;
      const prior = byFamily.get(source.family);
      if (ids.size > 1 || prior === null || (prior && prior.project !== project)) {
        byFamily.set(source.family, null);
        continue;
      }
      if (
        !prior ||
        source.d.when < prior.source.d.when ||
        (source.d.when === prior.source.d.when && source.d.id < prior.source.d.id)
      )
        byFamily.set(source.family, { source, project });
    }
    const sources = [...byFamily.values()].flatMap((row) => {
      if (!row) return [];
      const created = active.get(row.project)?.createdAt;
      if (first && (!created || created >= d.when)) return [];
      return [{ ...row, persons: attendees(row.source) }];
    });
    const counts = new Map<string, number>();
    for (const t of sources) counts.set(t.project, (counts.get(t.project) ?? 0) + 1);
    const [most, second] = [...counts].sort((a, b) => b[1] - a[1]);
    if (most && most[1] > (second?.[1] ?? 0) && !input.deny.has(d.id + ':' + most[0]))
      popular.set(d.id, most[0]);
    // Downweight ubiquitous identities. Each family contributes one observation.
    const shared = (keys: Set<string>, read: (t: (typeof sources)[number]) => Set<string>) => {
      const weight = new Map(
        [...keys].map((k) => {
          const freq = sources.filter((t) => read(t).has(k)).length;
          return [k, Math.log((1 + sources.length) / (1 + freq)) + 1];
        }),
      );
      return (t: (typeof sources)[number]) =>
        [...keys].reduce((sum, k) => sum + (read(t).has(k) ? weight.get(k)! : 0), 0);
    };
    const early = shared(target.roster, (t) => t.source.roster);
    const p = shared(persons, (t) => t.persons),
      a = shared(target.actors, (t) => t.source.actors),
      o = shared(target.orgs, (t) => t.source.orgs);
    const totals = new Map<string, Record<View, number>>();
    for (const t of sources) {
      const person = p(t),
        actor = a(t),
        org = o(t);
      const s = totals.get(t.project) ?? {
        attendees: 0,
        actors: 0,
        organizations: 0,
        joint: 0,
        combined: 0,
        corroborated: 0,
        without: 0,
        earlyPeople: 0,
        early: 0,
        team: 0,
      };
      s.without += actor + org;
      // Counterfactual only. Keep all other time and label gates unchanged.
      s.earlyPeople += early(t);
      s.early += Math.max(early(t), actor) + org;
      if ([...persons].filter((k) => t.persons.has(k)).length >= 2) s.team++;
      s.attendees += person;
      s.actors += actor;
      s.organizations += org;
      // Attendance never proves employment. Avoid counting the same person twice.
      s.combined += Math.max(person, actor) + org;
      if (person && org) s.joint++;
      if ((actor || person) && org) s.corroborated++;
      totals.set(t.project, s);
    }
    for (const v of views) {
      const [winner, next] = [...totals].sort((a, b) => b[1][v] - a[1][v]);
      if (!winner || winner[1][v] - (next?.[1][v] ?? 0) <= 1e-9) continue;
      if (v === 'corroborated' && (winner[1][v] < 2 || next?.[1][v] > 0)) continue;
      const id = winner[0];
      if (!input.deny.has(d.id + ':' + id)) maps.get(v)!.set(d.id, [{ kind: 'project', id, novel: false }]);
    }
  }
  // Score once per family on the same targets for both policies. Only
  // unambiguous project references participate in the paired comparison.
  const targets = new Map<string, Set<string>>();
  for (const r of refs) {
    const family = families.get(r.meetingId);
    if (!family || r.kind !== 'project') continue;
    if (!targets.has(family)) targets.set(family, new Set());
    targets.get(family)!.add(r.scopeId);
  }
  const ordered = [...meetings].sort(
    (a, b) => a.d.when.localeCompare(b.d.when) || a.d.id.localeCompare(b.d.id),
  );
  function report(v: View) {
    const picks = maps.get(v)!;
    const control = { both: 0, onlyRelation: 0, onlyPopular: 0, neither: 0 };
    const compared = new Set<string>();
    for (const { d, family } of ordered) {
      const guess = picks.get(d.id)?.[0]?.id;
      const baseline = popular.get(d.id);
      const truth = targets.get(family);
      if (
        !guess ||
        !baseline ||
        truth?.size !== 1 ||
        compared.has(family) ||
        !refs.some((r) => r.meetingId === d.id && r.kind === 'project')
      )
        continue;
      compared.add(family);
      control[
        truth.has(guess)
          ? truth.has(baseline)
            ? 'both'
            : 'onlyRelation'
          : truth.has(baseline)
            ? 'onlyPopular'
            : 'neither'
      ]++;
    }
    const filter = (fn: (meeting: string, id: string) => boolean) =>
      score(new Map([...picks].filter(([m, [p]]) => fn(m, p.id))));
    return {
      control,
      total: score(picks),
      added: filter((m) => !guarded.has(m)),
      newCandidate: filter((m, id) => !admitted.some((layer) => layer.get(m)?.some((t) => t.id === id))),
      agreement: filter((m, id) => admitted.some((layer) => layer.get(m)?.some((t) => t.id === id))),
      unnamed: filter((m, id) => {
        const s = active.get(id)!;
        const body = meetings.find((t) => t.d.id === m)!.body;
        return ![s.name, ...(s.aliases ?? [])].some((n) => clean(n) && body.includes(clean(n)));
      }),
    };
  }
  // Group by current identity availability only after predictions are frozen.
  // Use one deterministic target per family for the paired ablation.
  const canonical = new Set<string>();
  const independent = ordered.filter(({ family }) => {
    if (canonical.has(family)) return false;
    canonical.add(family);
    return true;
  });
  const strata = [0, 1, 2].map((size) => {
    const inGroup = (t: Entry) => Math.min(2, t.roster.size) === size;
    const ids = new Set(meetings.filter(inGroup).map((t) => t.d.id));
    const slice = (v: View) => score(new Map([...maps.get(v)!].filter(([id]) => ids.has(id)))).project;
    const stack = score(new Map([...kept].filter(([id]) => ids.has(id))));
    const effect = {
      bothHit: 0,
      bothRisk: 0,
      fixed: 0,
      broken: 0,
      addedHit: 0,
      addedRisk: 0,
      lostHit: 0,
      lostRisk: 0,
    };
    for (const { d, family } of independent.filter(inGroup)) {
      const truth = targets.get(family);
      if (truth?.size !== 1 || !refs.some((r) => r.meetingId === d.id && r.kind === 'project')) continue;
      const before = maps.get('without')!.get(d.id)?.[0].id;
      const after = maps.get(first ? 'early' : 'combined')!.get(d.id)?.[0].id;
      if (before && after) {
        if (truth.has(before)) effect[truth.has(after) ? 'bothHit' : 'broken']++;
        else effect[truth.has(after) ? 'fixed' : 'bothRisk']++;
      } else if (after) effect[truth.has(after) ? 'addedHit' : 'addedRisk']++;
      else if (before) effect[truth.has(before) ? 'lostHit' : 'lostRisk']++;
    }
    const referenced = [...ids].filter((m) =>
      refs.some((r) => r.meetingId === m && r.kind === 'project'),
    ).length;
    return {
      size: ids.size,
      referenced,
      stack: stack.project,
      coverage: stack.covered,
      verified: stack.verified,
      risk: stack.risk,
      unknown: stack.unknown,
      without: slice('without'),
      combined: slice('combined'),
      attendees: slice('attendees'),
      earlyPeople: slice('earlyPeople'),
      early: slice('early'),
      team: slice('team'),
      effect,
    };
  });
  return {
    strata,
    signals,
    attendees: report('attendees'),
    actors: report('actors'),
    organizations: report('organizations'),
    joint: report('joint'),
    combined: report('combined'),
    corroborated: report('corroborated'),
  };
}

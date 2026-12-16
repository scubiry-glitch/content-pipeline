import type { DeliveryIndex, DeliveryProof } from './deliveryScopes.js';
import type { MeetingClue } from './subjectGrowth.js';
import { meetingNames } from './subjectGrowth.js';
import type { SuggestDb } from './suggestRepository.js';
import { agendaProject } from './projectAgenda.js';
import { loadSameMeetingMap } from '../dedupe/sameMeetingRepository.js';
import { meetingFamilies, eligibleSubject } from './scopeDiscovery.js';

type Kind = 'client' | 'project';
type Scope = { id: string; kind: Kind; name: string; status: string; deliveryOrigin?: boolean };
export type DeliveryPolicy = {
  workspace: string;
  families: ReadonlyMap<string, string>;
  reservations: { name: string; owner: string | null }[];
  deny: ReadonlySet<string>;
  manualProjects: ReadonlyMap<string, string>;
  cutoff?: string;
};
export type GrowthTag = {
  kind: Kind;
  name: string;
  id: string | undefined;
  meetings: string[];
  deliveryOrigin?: boolean;
};

export async function readReservations(
  db: SuggestDb,
  workspace: string,
): Promise<DeliveryPolicy['reservations']> {
  if (!workspace) throw Error('workspace required');
  const { rows } = await db.query(
    `WITH entries AS (
 SELECT e.id,e.name,CASE WHEN e.state='confirmed' AND left(e.external_key,9)='mn_scope:'
 THEN substr(e.external_key,10) END AS owner
 FROM kernel_registry_entries e WHERE e.workspace_id=$1 AND e.kind='scope' AND e.state IN ('merged','rejected','confirmed')
 )
 SELECT name,owner FROM entries
 UNION SELECT a.alias,e.owner FROM kernel_registry_aliases a JOIN entries e ON e.id=a.entry_id WHERE a.workspace_id=$1
 UNION SELECT unnest(array_prepend(canonical_name,aliases)),NULL FROM mn_people
 WHERE workspace_id=$1 AND metadata->>'is_person' IS DISTINCT FROM 'false'
 AND coalesce(metadata->>'person_kind','person')='person'`,
    [workspace],
  );
  return rows.filter((x) => x.name);
}

export async function readDeliveryPolicy(db: SuggestDb, workspace: string): Promise<DeliveryPolicy> {
  const reservations = await readReservations(db, workspace);
  const families = await loadSameMeetingMap(db, [workspace]);
  // Include newly removed assignments before applyClassification records the exclusion.
  const { rows } = await db.query(
    `WITH latest AS (
 SELECT DISTINCT ON(meeting_id,scope_id) meeting_id,scope_id,event
 FROM mn_scope_tag_events WHERE workspace_id=$1 ORDER BY meeting_id,scope_id,id DESC)
 SELECT meeting_id,scope_id,false AS locked FROM mn_scope_suggestions WHERE workspace_id=$1 AND state='rejected'
 UNION SELECT meeting_id,scope_id,false FROM mn_scope_tag_events WHERE workspace_id=$1 AND event='excluded'
 UNION SELECT meeting_id,scope_id,false FROM latest l WHERE l.event IN ('auto','manual') AND NOT EXISTS(
 SELECT 1 FROM mn_scope_members m WHERE m.workspace_id=$1 AND m.meeting_id=l.meeting_id AND m.scope_id=l.scope_id)
 UNION SELECT m.meeting_id,m.scope_id,true FROM mn_scope_members m JOIN mn_scopes s ON s.workspace_id=$1
 AND s.id=m.scope_id AND s.kind='project' WHERE m.workspace_id=$1 AND
 (m.bound_by IS NOT NULL OR m.reason IS DISTINCT FROM 'adr008:classification:v1')`,
    [workspace],
  );
  const deny = new Set<string>(),
    manualProjects = new Map<string, string>();
  for (const r of rows) {
    if (r.locked) manualProjects.set(r.meeting_id, r.scope_id);
    else deny.add(r.meeting_id + ':' + r.scope_id);
  }
  return { workspace, families, reservations, deny, manualProjects };
}

const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const compact = (s: string) => norm(s).replace(/\s+/g, '');
const roles = ['project', 'provider', 'recipient'] as const;
type Role = (typeof roles)[number];
const kindOf = (role: Role): Kind => (role === 'project' ? 'project' : 'client');

// Only original Stage evidence can support another meeting. Inferred assignments,
// directory names, other versions of one transcript and duplicate actions have no vote.
export function deliveryGrowth(
  meetings: MeetingClue[],
  scopes: Scope[],
  index: DeliveryIndex,
  policy: DeliveryPolicy,
  base: GrowthTag[],
  agendas: Map<string, string[]>,
): GrowthTag[] {
  if (!policy.workspace || index.size < 2) return base;
  const families = meetingFamilies(meetings, policy.families);
  const independent = (a: DeliveryProof, b: DeliveryProof) =>
    families.get(a.meeting) !== families.get(b.meeting) &&
    a.key !== b.key &&
    compact(a.quote) !== compact(b.quote) &&
    compact(a.action) !== compact(b.action);
  const rows = meetings.flatMap((m) =>
    (index.get(m.id)?.proofs ?? []).filter(
      (p) =>
        p.workspace === policy.workspace &&
        p.meeting === m.id &&
        p.at &&
        p.key &&
        p.action &&
        p.quote &&
        m.ingestedAt &&
        p.at >= m.ingestedAt &&
        (!policy.cutoff || p.at <= policy.cutoff),
    ),
  );
  const projectNames = scopes.filter((s) => s.kind === 'project').map((s) => s.name);
  const blocked = new Map<string, Set<string> | 'all'>();
  for (const m of meetings) {
    if (!index.has(m.id)) continue;
    const agenda = agendaProject(m, agendas.get(m.id) ?? [], projectNames);
    const names = meetingNames(m, projectNames).projects;
    const prior = base.filter((t) => t.kind === 'project' && t.meetings.includes(m.id)).map((t) => t.name);
    blocked.set(
      m.id,
      agenda === 'ambiguous'
        ? 'all'
        : new Set(
            [...prior, ...names, ...(index.get(m.id)?.projects ?? []), ...(agenda ? [agenda.name] : [])].map(
              norm,
            ),
          ),
    );
  }
  const claimed = { project: new Set<string>(), client: new Set<string>() };
  for (const p of rows) for (const k of roles) if (p[k]) claimed[kindOf(k)].add(norm(p[k]!));
  const allowed = (meeting: string, role: Role, name: string) => {
    const n = norm(name),
      kind = kindOf(role);
    const matches = scopes.filter((s) => norm(s.name) === n),
      s = matches[0];
    if (
      matches.length > 1 ||
      (s && (s.status !== 'active' || s.kind !== kind || policy.deny.has(meeting + ':' + s.id)))
    )
      return false;
    if (policy.reservations.some((x) => norm(x.name) === n && (!s || x.owner !== s.id))) return false;
    if (
      !s &&
      scopes.some((x) => norm(x.name).length >= 2 && (norm(x.name).includes(n) || n.includes(norm(x.name))))
    )
      return false;
    if (claimed[kind === 'project' ? 'client' : 'project'].has(n)) return false;
    if (role === 'project') {
      const lock = policy.manualProjects.get(meeting);
      if (lock && s?.id !== lock) return false;
      const other = blocked.get(meeting);
      if (other === 'all' || (other && [...other].some((v) => v !== n))) return false;
    }
    return true;
  };
  const original = rows.filter((p) => {
    const fields = roles.flatMap((k) => (p[k] ? [norm(p[k]!)] : []));
    return (
      fields.length === new Set(fields).size &&
      fields.every((n) => eligibleSubject(n, norm(p.quote), p.quote)) &&
      p.quote.includes(p.deliverable) &&
      eligibleSubject(p.deliverable, norm(p.action), p.action)
    );
  });
  const groups = new Map<string, GrowthTag>();
  function add(meeting: string, role: Role, name: string) {
    const kind = kindOf(role),
      key = kind + ':' + norm(name);
    const s = scopes.find((s) => s.kind === kind && norm(s.name) === norm(name));
    const group = groups.get(key) ?? {
      kind,
      name: s?.name ?? name,
      id: s?.id,
      meetings: [] as string[],
      deliveryOrigin: !s || !!s.deliveryOrigin,
    };
    if (!group.meetings.includes(meeting)) group.meetings.push(meeting);
    groups.set(key, group);
  }
  const byRole = new Map<string, { role: Role; peers: DeliveryProof[] }>();
  for (const p of original)
    for (const role of roles) {
      const name = p[role];
      if (!name || !allowed(p.meeting, role, name)) continue;
      const key = role + ':' + norm(name);
      const group = byRole.get(key) ?? { role, peers: [] as DeliveryProof[] };
      group.peers.push(p);
      byRole.set(key, group);
    }
  for (const { role, peers } of byRole.values()) {
    for (const p of peers) if (peers.some((q) => independent(p, q))) add(p.meeting, role, p[role]!);
  }
  // Missing project: two explicit, independently witnessed deliveries must agree
  // on the item and both sides. Keep competing claims visible even if rejected.
  const signature = (p: DeliveryProof) =>
    p.provider && p.recipient
      ? JSON.stringify([p.deliverable, p.provider, p.recipient].map(norm))
      : undefined;
  const eligible = new Set(original);
  const byDelivery = new Map<string, DeliveryProof[]>();
  for (const q of rows) {
    const key = signature(q);
    if (!q.project || !key) continue;
    const candidates = byDelivery.get(key) ?? [];
    candidates.push(q);
    byDelivery.set(key, candidates);
  }
  for (const p of original) {
    const key = signature(p);
    if (
      p.project ||
      !key ||
      !allowed(p.meeting, 'provider', p.provider!) ||
      !allowed(p.meeting, 'recipient', p.recipient!)
    )
      continue;
    const candidates = byDelivery.get(key) ?? [];
    if (new Set(candidates.map((q) => norm(q.project!))).size !== 1) continue;
    const name = candidates[0].project!;
    if (!allowed(p.meeting, 'project', name)) continue;
    const witnesses = candidates.filter(
      (q) => eligible.has(q) && independent(p, q) && roles.every((k) => allowed(q.meeting, k, q[k]!)),
    );
    if (witnesses.some((a) => witnesses.some((b) => independent(a, b)))) add(p.meeting, 'project', name);
  }
  const conflicts = new Set<string>();
  const projectTags = [...groups.values()].filter((g) => g.kind === 'project');
  for (const t of projectTags)
    for (const m of t.meetings)
      if (projectTags.some((other) => other !== t && other.meetings.includes(m))) conflicts.add(m);
  const merged = new Map(base.map((t) => [t.kind + ':' + norm(t.name), t]));
  for (const [key, t] of groups) {
    const ids = t.meetings.filter((m) => t.kind !== 'project' || !conflicts.has(m)).sort();
    if (!ids.length || (t.deliveryOrigin && ids.length < 2)) continue;
    const prior = merged.get(key);
    merged.set(
      key,
      prior
        ? { ...prior, meetings: [...new Set([...prior.meetings, ...ids])].sort() }
        : { ...t, meetings: ids },
    );
  }
  return [...merged.values()];
}

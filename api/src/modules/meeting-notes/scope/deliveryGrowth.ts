import { responsibilityTask } from './organizationActions.js';
import { pairedDecisions } from './registeredDecisions.js';
import { classificationIdentity } from './classificationIdentity.js';
import { pairedParticipants } from './pairedParticipants.js';
import { commissionProjects } from './commissionProject.js';
import { focusedCompanies } from './companyEvidence.js';
import { corroboratedSeries, specificCompany } from './organizationSeries.js';
import { eligibleCommission, type DeliveryIndex, type DeliveryProof } from './deliveryScopes.js';
import type { MeetingClue } from './subjectGrowth.js';
import { meetingNames } from './subjectGrowth.js';
import type { SuggestDb } from './suggestRepository.js';
import { agendaProject } from './projectAgenda.js';
import { loadSameMeetingMap } from '../dedupe/sameMeetingRepository.js';
import { hasIndependentMeetings, meetingFamilies, eligibleSubject } from './scopeDiscovery.js';

type Kind = 'client' | 'project';
export type DeliveryScope = {
  commissionKey?: string;
  id: string;
  kind: Kind;
  name: string;
  status: string;
  deliveryOrigin?: boolean;
  classificationOrigin?: boolean;
  ownerEntity?: string;
  entityId?: string | null;
  parentId?: string | null;
};
export type DeliveryPolicy = {
  workspace: string;
  families: ReadonlyMap<string, string>;
  reservations: { name: string; owner: string | null; role?: string; alias?: boolean; person?: boolean; registeredAt?: string; future?: boolean }[];
  deny: ReadonlySet<string>;
  manualProjects: ReadonlyMap<string, string>;
  cutoff?: string;
};
export type GrowthTag = {
  commissionKey?: string;
  kind: Kind;
  name: string;
  id: string | undefined;
  meetings: string[];
  deliveryOrigin?: boolean;
  ownerEntity?: string;
};

export async function readReservations(
  db: SuggestDb,
  workspace: string,
): Promise<DeliveryPolicy['reservations']> {
  if (!workspace) throw Error('workspace required');
  const { rows } = await db.query(
    `WITH entries AS (
 SELECT e.id,e.name,e.role,e.state,e.merged_into,to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "registeredAt",CASE WHEN e.state='confirmed' AND left(e.external_key,9)='mn_scope:'
 THEN substr(e.external_key,10) END AS owner
 FROM kernel_registry_entries e WHERE e.workspace_id=$1 AND e.kind='scope' AND e.state IN ('merged','rejected','confirmed')
 )
 SELECT e.name,e.owner,e."registeredAt",e.role,false AS alias,false AS person FROM entries e
 WHERE NOT (e.state='merged' AND EXISTS (
   SELECT 1 FROM entries target JOIN kernel_registry_aliases a ON a.entry_id=target.id AND a.workspace_id=$1
   WHERE target.id=e.merged_into AND target.owner IS NOT NULL AND target.role=e.role AND a.alias=e.name))
 UNION SELECT a.alias,e.owner,NULL,e.role,true,false FROM kernel_registry_aliases a JOIN entries e ON e.id=a.entry_id WHERE a.workspace_id=$1
 UNION SELECT unnest(array_prepend(canonical_name,aliases)),NULL,NULL,NULL,false,true FROM mn_people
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
const roles = ['project', 'provider', 'recipient', 'commissioner'] as const;
type Role = (typeof roles)[number];
const roleName = (p: DeliveryProof, role: Role) =>
  role === 'commissioner' ? (p.context?.commissioner.value ?? p.commissioner) : p[role];
const kindOf = (role: Role | 'owner'): Kind => (role === 'project' ? 'project' : 'client');

// Only original Stage evidence can support another meeting. Inferred assignments,
// directory names, other versions of one transcript and duplicate actions have no vote.
export function deliveryGrowth(
  meetings: MeetingClue[],
  scopes: DeliveryScope[],
  index: DeliveryIndex,
  policy: DeliveryPolicy,
  base: GrowthTag[],
  agendas: Map<string, string[]>,
  families = meetingFamilies(meetings, policy.families),
): GrowthTag[] {
  if (!policy.workspace || index.size < 2) return base;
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
  for (const p of rows)
    for (const k of roles) {
      const name = roleName(p, k);
      if (name) claimed[kindOf(k)].add(norm(name));
    }
  // An institutional owner is a related party, never a delivery direction
  // or a project. Do not pool a single assignment with a single delivery.
  const visible = (
    m: MeetingClue,
    a: {
      workspace: string;
      meeting: string;
      key: string;
      name: string;
      entity: string;
      quote: string;
      at: string;
    },
  ) =>
    a.workspace === policy.workspace &&
    a.meeting === m.id &&
    a.key &&
    a.name &&
    a.entity &&
    a.quote &&
    m.ingestedAt &&
    a.at >= m.ingestedAt &&
    (!policy.cutoff || a.at <= policy.cutoff);
  const participants = meetings.flatMap((m) =>
    (index.get(m.id)?.participants ?? []).filter(
      (a) =>
        a.workspace === policy.workspace && a.meeting === m.id && a.key && a.at && m.ingestedAt &&
        a.at >= m.ingestedAt && (!policy.cutoff || a.at <= policy.cutoff) &&
        eligibleSubject(a.name, norm(a.quote), a.quote) && eligibleSubject(a.matter, norm(a.quote), a.quote),
    ),
  );
  const owners = meetings.flatMap((m) =>
    (index.get(m.id)?.owners ?? []).filter((a) => a.task && visible(m, a)),
  );
  const series = meetings.flatMap((m) => (index.get(m.id)?.series ?? []).filter((a) => visible(m, a)));
  const institutions = [...owners, ...series];
  for (const a of institutions) claimed.client.add(norm(a.name));
  // Keep conflicting roles and projects visible even if a vote is excluded.
  for (const a of participants) {
    claimed[a.kind ?? 'client'].add(norm(a.name));
    const names = blocked.get(a.meeting);
    if (a.kind === 'project' && names && names !== 'all') names.add(norm(a.name));
  }
  const resolve = policy.cutoff && classificationIdentity(scopes, policy);
  const allowed = (meeting: string, role: Role | 'owner', name: string, entity?: string) => {
    const n = norm(name),
      kind = kindOf(role);
    const matches = scopes.filter((s) => norm(s.name) === n),
      s = matches[0];
    if (
      matches.length > 1 ||
      (s && (s.status !== 'active' || s.kind !== kind || policy.deny.has(meeting + ':' + s.id)))
    )
      return false;
    if (s?.commissionKey) return false;
    if (s?.ownerEntity && s.ownerEntity !== entity) return false;
    if (
      entity &&
      ((s?.entityId && s.entityId !== entity) ||
        scopes.some((x) => x !== s && (x.entityId === entity || x.ownerEntity === entity)))
    )
      return false;
    // Project activity and explicit fields must agree on late registrations,
    // including conflicting claimants and the veto of either witness.
    if (!s && kind === 'project' && resolve) {
      if (!resolve(kind, name, meeting)) return false;
    } else if (
      policy.reservations.some((x) => {
        if (norm(x.name) !== n) return false;
        // A later exact registration cannot prevent earlier discovery. It can
        // still veto either witness, but never supply a positive identity.
        if (!s && entity && policy.cutoff && kind === 'client' && x.future && x.owner) return policy.deny.has(meeting + ':' + x.owner);
        return !s || x.owner !== s.id;
      })
    )
      return false;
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
    const fields = [p.project, p.provider, p.recipient].flatMap((v) => (v ? [norm(v)] : []));
    const issuer = p.commissioner;
    if (issuer && (
      !p.explicitOnly || p.context ||
      !eligibleSubject(issuer, norm(p.quote), p.quote) ||
      [p.provider, p.project].some(n => n && norm(n) === norm(issuer))
    )) return false;
    if (p.context) {
      const { commissioner } = p.context;
      if ([p.project, p.provider].some((v) => v && norm(v) === norm(commissioner.value))) return false;
      if (!eligibleCommission(p.context, p.deliverable, p.action, p.quote)) return false;
    }
    return (
      fields.length === new Set(fields).size &&
      fields.every((n) => eligibleSubject(n, norm(p.quote), p.quote)) &&
      p.quote.includes(p.deliverable) &&
      eligibleSubject(p.deliverable, norm(p.action), p.action)
    );
  });
  // A single witnessed project on a second branch still vetoes a meeting-wide inference.
  for (const p of original) {
    const names = blocked.get(p.meeting);
    if (p.project && names && names !== 'all') names.add(norm(p.project));
  }
  const groups = new Map<string, GrowthTag>();
  function add(meeting: string, role: Role | 'owner', name: string, entity?: string) {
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
    if (entity && !s) group.ownerEntity = entity;
    if (!group.meetings.includes(meeting)) group.meetings.push(meeting);
    groups.set(key, group);
  }
  const byRole = new Map<string, { role: Role; peers: DeliveryProof[] }>();
  for (const p of original)
    for (const role of roles) {
      const name = roleName(p, role);
      if (!name || !allowed(p.meeting, role, name)) continue;
      const key = role + ':' + norm(name);
      const group = byRole.get(key) ?? { role, peers: [] as DeliveryProof[] };
      group.peers.push(p);
      byRole.set(key, group);
    }
  for (const { role, peers } of byRole.values()) {
    for (const p of peers) if (peers.some((q) => independent(p, q))) add(p.meeting, role, roleName(p, role)!);
  }
  for (const a of pairedParticipants(participants, institutions, scopes, policy, families,
    (p) => allowed(p.meeting, p.kind ?? 'owner', p.name, p.entity))) {
    add(a.meeting, a.kind ?? 'owner', a.name, a.entity);
  }
  const names = new Map<string, Set<string>>();
  for (const a of institutions) {
    const key = norm(a.name);
    const ids = names.get(key) ?? new Set<string>();
    ids.add(a.entity);
    names.set(key, ids);
  }
  // Keep a group formed by independent role evidence stable on its next replay.
  // A name-only group cannot be pinned retroactively by an owner vote.
  const byNameOnly = new Set([...groups.keys(), ...base.map((t) => t.kind + ':' + norm(t.name))]);
  const permittedInstitution = (a: (typeof institutions)[number]) =>
    names.get(norm(a.name))?.size === 1 &&
    !institutions.some((b) => b.entity === a.entity && norm(b.name) !== norm(a.name)) &&
    !byNameOnly.has('project:' + norm(a.name)) &&
    (!byNameOnly.has('client:' + norm(a.name)) ||
      scopes.some((s) => s.kind === 'client' && !s.deliveryOrigin && norm(s.name) === norm(a.name)) ||
      ('direct' in a && base.some((t) => t.kind === 'client' && !t.id && norm(t.name) === norm(a.name)))) &&
    allowed(a.meeting, 'owner', a.name, a.entity);
  const namesInUse = [...policy.reservations, ...institutions, ...base];
  const compatible = (a: { name: string; meeting: string }, b: { meeting: string }) =>
    !base.some(
      (t) =>
        t.kind === 'client' &&
        !t.id &&
        norm(t.name) === norm(a.name) &&
        !t.meetings.includes(a.meeting) &&
        !t.meetings.includes(b.meeting),
    );
  const accepted = corroboratedSeries(
    series.filter((a) => permittedInstitution(a) && specificCompany(a, scopes, namesInUse)),
    families,
    compatible,
  );
  for (const a of accepted) add(a.meeting, 'owner', a.name, a.entity);
  const company = meetings.flatMap(m => (index.get(m.id)?.company ?? []).filter(c =>
    c.workspace === policy.workspace && c.meeting === m.id && m.ingestedAt && c.at >= m.ingestedAt &&
    (!policy.cutoff || c.at <= policy.cutoff)));
  const focused = focusedCompanies(company, families, scopes, namesInUse, (meeting, name, entity) =>
    !byNameOnly.has('project:' + name) &&
    (!byNameOnly.has('client:' + name) ||
      scopes.some(s => s.kind === 'client' && !s.deliveryOrigin && norm(s.name) === name) ||
      base.some(t => t.kind === 'client' && !t.id && norm(t.name) === name)) &&
    !institutions.some(a => (a.entity === entity) !== (norm(a.name) === name)) &&
    allowed(meeting, 'owner', name, entity), compatible,
    (id, name, target) =>
      base.some(t => t.kind === 'client' && t.id === target && norm(t.name) === name && t.meetings.includes(id)) &&
      meetings.some(m => m.id === id && m.names.some(n => n.kind === 'client' && norm(n.name) === name)),
  );
  for (const a of focused) add(a.meeting, 'owner', a.name, a.entity);
  const decisions = meetings.flatMap(m => {
    const a = index.get(m.id)?.registered;
    return a && a.meeting === m.id && m.ingestedAt && a.created < m.ingestedAt && a.at >= m.ingestedAt &&
      (!policy.cutoff || a.at <= policy.cutoff) ? [a] : [];
  });
  const pairs = pairedDecisions(decisions, policy, scopes, families, (meeting, name) =>
    !names.has(norm(name)) && ![...groups.values(), ...base].some(g => norm(g.name) === norm(name)) &&
    allowed(meeting, 'owner', name));
  for (const a of pairs) add(a.meeting, 'owner', a.name);
  const eligibleOwners = owners.filter((a) => permittedInstitution(a) && responsibilityTask(a));
  for (const a of eligibleOwners) {
    if (
      eligibleOwners.some(
        (b) =>
          a.entity === b.entity &&
          norm(a.name) === norm(b.name) &&
          families.get(a.meeting) !== families.get(b.meeting) &&
          a.key !== b.key &&
          responsibilityTask(a) !== responsibilityTask(b) &&
          compact(a.quote) !== compact(b.quote),
      )
    ) {
      add(a.meeting, 'owner', a.name, a.entity);
    }
  }
  // Missing project: two explicit, independently witnessed deliveries must agree
  // on the item and both sides. Keep competing claims visible even if rejected.
  const signature = (p: DeliveryProof) =>
    p.provider && p.recipient
      ? JSON.stringify([p.deliverable, p.provider, p.recipient].map(norm))
      : undefined;
  const eligible = new Set(original);
  const contract = (p: DeliveryProof) =>
    p.context &&
    JSON.stringify(
      [p.context.commissioner.value, p.context.objective.value, p.context.acceptance.value].map(norm),
    );
  const permitted = (p: DeliveryProof) =>
    !p.explicitOnly && roles.every((k) => {
      const name = roleName(p, k);
      return !name || allowed(p.meeting, k, name);
    });
  const byContract = new Map<string, DeliveryProof[]>();
  const byDelivery = new Map<string, DeliveryProof[]>();
  for (const q of rows) {
    if (!q.project) continue;
    const code = contract(q);
    if (code) byContract.set(code, [...(byContract.get(code) ?? []), q]);
    const key = signature(q);
    if (!key) continue;
    const candidates = byDelivery.get(key) ?? [];
    candidates.push(q);
    byDelivery.set(key, candidates);
  }
  for (const p of original) {
    if (p.project || !permitted(p)) continue;
    const key = signature(p),
      code = contract(p);
    const exact = key ? (byDelivery.get(key) ?? []) : [];
    const linked = code ? (byContract.get(code) ?? []) : [];
    const candidates = [...exact, ...linked];
    // Do not pool one weak witness from each route. A conflicting role,
    // project or acceptance condition stays visible even if that vote is vetoed.
    if (new Set(candidates.map((q) => norm(q.project!))).size !== 1) continue;
    if (new Set([p, ...candidates].flatMap((q) => contract(q) ?? [])).size > 1) continue;
    const name = candidates[0].project!;
    if (!allowed(p.meeting, 'project', name)) continue;
    const supported = (sources: DeliveryProof[], different: boolean) => {
      const usable = sources.filter((q) => eligible.has(q) && independent(p, q) && permitted(q));
      return usable.some((a) =>
        usable.some((b) => independent(a, b) && (!different || norm(a.deliverable) !== norm(b.deliverable))),
      );
    };
    // For a new deliverable the same agreement must already span two
    // different work products. A change of an explicit party requires review.
    if (
      ['provider', 'recipient'].some(
        (k) =>
          new Set(
            [p, ...linked].flatMap((q) => {
              const n = roleName(q, k as Role);
              return n ? [norm(n)] : [];
            }),
          ).size > 1,
      )
    )
      continue;
    if (supported(exact, false) || supported(linked, true)) add(p.meeting, 'project', name);
  }
  const conflicts = new Set<string>();
  const projectTags = [...groups.values()].filter((g) => g.kind === 'project');
  for (const t of projectTags)
    for (const m of t.meetings)
      if (projectTags.some((other) => other !== t && other.meetings.includes(m))) conflicts.add(m);
  const merged = new Map(base.map((t) => [t.kind + ':' + norm(t.name), t]));
  for (const [key, t] of groups) {
    const ids = t.meetings.filter((m) => t.kind !== 'project' || !conflicts.has(m)).sort();
    if (!ids.length || (t.deliveryOrigin && !hasIndependentMeetings(ids, families))) continue;
    const prior = merged.get(key);
    merged.set(
      key,
      prior
        ? { ...prior, meetings: [...new Set([...prior.meetings, ...ids])].sort() }
        : { ...t, meetings: ids },
    );
  }
  const prior = [...merged.values()];
  const discovered = commissionProjects(rows, scopes, policy, prior, independent, (p, project) => {
    const other = blocked.get(p.meeting);
    if (!eligible.has(p) || !permitted(p) || other === 'all') return false;
    if (project && !allowed(p.meeting, 'project', project)) return false;
    return !other?.size || (!!p.project && !!project && other.size === 1 && other.has(norm(project)));
  });
  for (const tag of discovered) {
    const key = tag.kind + ':' + norm(tag.name);
    const old = merged.get(key);
    merged.set(key, old ? { ...old, meetings: [...new Set([...old.meetings, ...tag.meetings])].sort() } : tag);
  }
  return [...merged.values()];
}

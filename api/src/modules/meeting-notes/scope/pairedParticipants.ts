import type { StageEndpoint, StageRelation } from '../../content-library/index.js';
import type { restoreFactWork } from '../runs/staged/stageFactWork.js';
import type { DeliveryPolicy, DeliveryScope } from './deliveryGrowth.js';
import { generic } from './scopeEvidence.js';
import type { Participation } from './deliveryScopes.js';

const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const compact = (s: string) => norm(s).replace(/\s+/g, '');

export function verifiedParticipant(
  f: ReturnType<typeof restoreFactWork>[number],
  runId: string | undefined,
  relations: StageRelation[],
  endpoints: StageEndpoint[],
): Participation | undefined {
  const name = f.projectActivity ?? f.participant;
  if (!name || !runId || (f.projectActivity && f.participant)) return;
  // The signed activity fixes the original fact and utterance. Only its
  // designated endpoint can identify the project or institution. A stale link is not
  // equivalent to a historical fact with no identity.
  const source = relations.filter(
    (x) =>
      x.workspaceId === f.workspace &&
      x.meetingId === f.meeting &&
      x.runId === runId &&
      'stage.fact:' + x.id === f.key,
  );
  if (source.length !== 1) return;
  const [fact] = source;
  const side = f.targetProject ? 'object' : 'subject';
  const entity = f.targetProject ? fact.objectEntityId : fact.subjectEntityId;
  function verified(side: StageEndpoint['side'], id: string, label: string, project: boolean) {
    const matches = endpoints.filter(
      (e) =>
        e.workspaceId === f.workspace && e.meetingId === f.meeting && e.id === fact.id && e.side === side,
    );
    if (!id || matches.length !== 1) return false;
    const [e] = matches;
    return (
      e.entity === id &&
      e.name === label &&
      (project ? e.entityType === 'project' : ['company', 'organization'].includes(e.entityType)) &&
      e.quote === f.quote &&
      e.createdAt === fact.createdAt &&
      e.turns?.length === 1 &&
      e.turns[0] === f.turn
    );
  }
  if (entity != null && !verified(side, entity, name, !!f.projectActivity)) return;
  if (
    f.targetProject &&
    fact.subjectEntityId != null &&
    !verified('subject', fact.subjectEntityId, fact.subject, false)
  )
    return;

  return {
    ...(entity ? { entity } : {}),
    ...(f.targetProject ? { targetProject: true as const } : {}),
    workspace: f.workspace,
    meeting: f.meeting,
    at: f.at,
    key: f.key,
    quote: f.quote,
    name,
    ...(f.projectActivity ? { kind: 'project' as const } : {}),
    matter: f.deliverable,
  };
}

type Identity = Pick<Participation, 'name' | 'entity' | 'kind'>;

// Only a confirmed alias and the same stored entity together can redirect
// participation after a rename. The registry does not date alias approval.
function resolve<T extends Identity>(a: T, scopes: DeliveryScope[], policy: DeliveryPolicy) {
  if (a.kind === 'project') return a;
  const key = norm(a.name);
  const named = scopes.filter((s) => norm(s.name) === key);
  const claims = policy.reservations.filter((r) => norm(r.name) === key);
  if (named.length || !claims.length || !a.entity || policy.cutoff) return a;
  const owner = claims[0].owner;
  if (
    !owner ||
    !claims.some((r) => r.alias) ||
    claims.some((r) => r.person || r.future || r.owner !== owner || r.role !== 'client')
  )
    return;
  const target = scopes.find((s) => s.id === owner);
  if (
    !target ||
    target.kind !== 'client' ||
    target.status !== 'active' ||
    (target.ownerEntity !== a.entity && target.entityId !== a.entity)
  )
    return;
  return { ...a, name: target.name };
}

// An activity is evidence for participation only. A separate owner claim
// can veto an ambiguous identity but cannot supply the second activity.
export function pairedParticipants(
  rows: Participation[],
  institutions: { name: string; entity: string }[],
  scopes: DeliveryScope[],
  policy: DeliveryPolicy,
  families: ReadonlyMap<string, string>,
  allowed: (a: Participation) => boolean,
) {
  if (!rows.length) return [];
  // Preserve conflicts under the original name even if one claimant can
  // follow a confirmed alias to a different display name.
  const raw = [...institutions, ...rows];
  const resolved = rows.map((a) => resolve(a, scopes, policy));
  const identities = raw.map((a) => resolve(a, scopes, policy) ?? a);
  const groups = new Map<string, Participation[]>();
  for (const [i, a] of resolved.entries()) {
    if (!a) continue;
    if (raw.some((b) => b.entity && b.entity !== a.entity && norm(b.name) === norm(rows[i].name))) continue;
    const name = norm(a.name);
    if (
      identities.some(
        (b) =>
          b.entity &&
          ((norm(b.name) === name && b.entity !== a.entity) ||
            (b.entity === a.entity && norm(b.name) !== name)),
      )
    )
      continue;
    if (a.kind === 'project' && (name.length < 3 || generic.test(name))) continue;
    const scope = scopes.find((s) => norm(s.name) === name);
    if (
      scope &&
      (scope.parentId ||
        (scope.entityId && scope.entityId !== a.entity) ||
        scopes.some((s) => s.parentId === scope.id))
    )
      continue;
    if (!allowed(a) || !families.has(a.meeting)) continue;
    const key = (a.kind ?? 'client') + ':' + name;
    const peers = groups.get(key) ?? [];
    peers.push(a);
    groups.set(key, peers);
  }
  const out: Participation[] = [];
  for (const peers of groups.values()) {
    for (const a of peers) {
      if (
        peers.some(
          (b) =>
            a.entity === b.entity &&
            // Two name-only targets cannot establish a new project on their own.
            (!a.targetProject || !b.targetProject || !!a.entity) &&
            a.key !== b.key &&
            families.get(a.meeting) !== families.get(b.meeting) &&
            compact(a.quote) !== compact(b.quote) &&
            compact(a.matter) !== compact(b.matter),
        )
      )
        out.push(a);
    }
  }
  return out;
}

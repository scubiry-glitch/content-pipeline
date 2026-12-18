import type { DeliveryPolicy, GrowthTag } from './deliveryGrowth.js';

type Kind = GrowthTag['kind'];
type Entry = { id: string; name: string; status: string; kind: Kind; deliveryOrigin?: boolean };
type Identity = { id?: string; name: string };
const key = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

function byName<T extends { name: string }>(items: T[]) {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item.name);
    const bucket = result.get(k) ?? [];
    bucket.push(item);
    result.set(k, bucket);
  }
  return result;
}

// A registry primary may outlive a rename. Only an explicit alias can redirect
// business evidence, and only to one active, unambiguous directory entry.
export function classificationIdentity(scopes: Entry[], policy?: DeliveryPolicy) {
  const entries = byName(scopes);
  const owners = new Map(scopes.map((s) => [s.id, s]));
  const claims = byName(policy?.reservations ?? []);
  return (kind: Kind, name: string, meeting: string, allowAlias = false): Identity | undefined => {
    const k = key(name);
    const named = entries.get(k) ?? [];
    if (!policy) return { name, id: named.find((s) => s.kind === kind)?.id };
    if (!policy.workspace || named.length > 1) return;
    const reservations = claims.get(k) ?? [];
    const owner = reservations[0]?.owner;
    if (reservations.some((r) => !r.owner || r.owner !== owner || (r.role && r.role !== kind))) return;
    const id = named[0]?.id ?? owner;
    if (id && policy.deny.has(meeting + ':' + id)) return;
    // A locked meeting cannot supply the second vote to create a competing project.
    const lock = policy.manualProjects.get(meeting);
    if (kind === 'project' && lock && lock !== id) return;
    if (named.length) {
      const existing = named[0];
      if (existing.kind !== kind || existing.status !== 'active' || (owner && existing.id !== owner)) return;
      return existing;
    }
    if (!owner) return { name };
    const target = owners.get(owner);
    // The future registration can veto an excluded witness, never supply an ID.
    if (
      policy.cutoff &&
      !target &&
      (kind === 'client' || (!lock && reservations.every((r) => r.role === kind))) &&
      reservations.every((r) => r.future && !r.alias && !r.person)
    )
      return { name };
    if (!allowAlias || policy.cutoff || reservations.some((r) => !r.alias || r.role !== kind)) return;
    if (!target || target.status !== 'active' || target.kind !== kind || target.deliveryOrigin) return;
    const canonical = key(target.name);
    if (
      entries.get(canonical)?.length !== 1 ||
      claims.get(canonical)?.some((r) => r.owner !== owner || (r.role && r.role !== kind))
    )
      return;
    return target;
  };
}

export type PartyRegistry = Pick<DeliveryPolicy, 'workspace' | 'reservations'>;
type PartyEntry = Entry & {
  workspace: string;
  createdAt?: string;
  parentId?: string | null;
  ownerEntity?: string;
  entityId?: string | null;
  commissionKey?: string;
};

// A repeated Stage subject identifies a participant, not a department. Resolve
// it against the same reservations as classification, before any label feedback.
// A registry timestamp dates the record, not a rename or an alias approval.
export function stagePartyDirectory(
  workspace: string,
  catalog: PartyEntry[],
  registry: PartyRegistry | undefined,
  cutoff?: string,
) {
  const here = catalog.filter((s) => s.workspace === workspace);
  const entries = here.filter((s) => cutoff === undefined || (s.createdAt && s.createdAt < cutoff));
  const reservations = registry?.workspace === workspace ? registry.reservations : [];
  const names = byName(entries),
    claims = byName(reservations);
  const resolve = classificationIdentity(entries, {
    workspace,
    reservations,
    cutoff,
    deny: new Set(),
    manualProjects: new Map(),
    families: new Map(),
  });
  return (kind: Kind, label: string, entity: string, meeting: string) => {
    const n = key(label);
    if (!n || !entity || !workspace || registry?.workspace !== workspace || cutoff === '')
      return { state: 'conflict' } as const;
    const primary = names.get(n) ?? [];
    const claimed = claims.get(n) ?? [];
    const old = claimed.find((c) => !c.alias && c.owner && c.role === kind);
    if (
      !primary.length &&
      old &&
      claimed.every((c) => c.owner === old.owner && c.role === kind && !c.alias)
    ) {
      const owner = entries.find((s) => s.id === old.owner && s.kind === kind && s.status === 'active');
      if (owner && (!cutoff || (old.registeredAt && old.registeredAt < cutoff)))
        return { state: 'stale' } as const;
    }
    const match = resolve(kind, label, meeting, true);
    if (
      !match ||
      entries.some((t) => t.id !== match.id && (t.entityId === entity || t.ownerEntity === entity))
    )
      return { state: 'conflict' } as const;
    if (!match.id) return { state: 'missing' } as const;
    const s = entries.find((t) => t.id === match.id);
    if (
      !s ||
      s.commissionKey ||
      s.deliveryOrigin ||
      (s.entityId && s.entityId !== entity) ||
      (s.ownerEntity && s.ownerEntity !== entity)
    )
      return { state: 'conflict' } as const;
    if (s.parentId || entries.some((t) => t.parentId === s.id)) return { state: 'hierarchy' } as const;
    if (!primary.length && s.entityId !== entity && s.ownerEntity !== entity)
      return { state: 'conflict' } as const;
    return { state: primary.length ? 'canonical' : 'alias', id: s.id } as const;
  };
}

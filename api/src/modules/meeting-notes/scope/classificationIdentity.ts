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
    if (named.length) {
      const existing = named[0];
      if (existing.kind !== kind || existing.status !== 'active' || (owner && existing.id !== owner)) return;
      return existing;
    }
    if (!owner) return { name };
    const target = owners.get(owner);
    // The future registration can veto an excluded witness, never supply an ID.
    if (policy.cutoff && !target && kind === 'client' && reservations.every((r) => r.future && !r.alias))
      return { name };
    if (!allowAlias || policy.cutoff || reservations.some((r) => !r.alias || r.role !== kind)) return;
    if (!target || target.status !== 'active' || target.kind !== kind || target.deliveryOrigin) return;
    const canonical = key(target.name);
    if (
      entries.get(canonical)?.length !== 1 ||
      claims.get(canonical)?.some((r) => r.owner !== owner || (r.role && r.role !== kind))
    )
      return;
    const lock = policy.manualProjects.get(meeting);
    if (kind === 'project' && lock && lock !== owner) return;
    return target;
  };
}

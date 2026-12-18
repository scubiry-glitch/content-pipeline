import type { DeliveryProof } from './deliveryScopes.js';

export type LocatedDelivery = DeliveryProof & { turn: number; itemStart: number };
const roles = ['project', 'provider', 'recipient'] as const;
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

function consistent(rows: LocatedDelivery[]) {
  const values = new Set<string>();
  for (const role of roles) {
    const names = new Set(rows.flatMap((p) => (p[role] ? [norm(p[role])] : [])));
    if (names.size > 1) return false;
    for (const name of names) {
      if (values.has(name)) return false;
      values.add(name);
    }
  }
  const contexts = new Set<string>();
  const issuers = new Set<string>();
  for (const p of rows) {
    const c = p.context;
    const issuer = c?.commissioner.value ?? p.commissioner;
    if (!issuer) continue;
    const party = norm(issuer);
    issuers.add(party);
    if (issuers.size > 1) return false;
    if (rows.some((q) => [q.project, q.provider].some((n) => n && norm(n) === party))) return false;
    if (c) contexts.add(JSON.stringify([party, norm(c.objective.value), norm(c.acceptance.value)]));
  }
  return contexts.size <= 1;
}

// Called within one selected successful run after both stages have been restored.
// Same words elsewhere, even in the same turn, may represent a different order.
export function alignDeliveries(
  mandates: LocatedDelivery[],
  facts: LocatedDelivery[],
  conditional: ReadonlySet<string> | undefined,
) {
  const groups = new Map<string, { direct: LocatedDelivery[]; facts: LocatedDelivery[] }>();
  function add(p: LocatedDelivery, kind: 'direct' | 'facts') {
    const key = JSON.stringify([p.workspace, p.meeting, p.at, p.turn, p.itemStart, p.deliverable]);
    const group = groups.get(key) ?? { direct: [], facts: [] };
    group[kind].push(p);
    groups.set(key, group);
  }
  for (const p of mandates) add(p, 'direct');
  for (const p of facts) add(p, 'facts');
  const projects = new Set<string>(),
    clients = new Set<string>(),
    proofs: DeliveryProof[] = [];
  for (const group of groups.values()) {
    const all = [...group.direct, ...group.facts];
    if (!consistent(all)) continue;
    for (const p of group.direct) {
      if (p.project) projects.add(p.project);
      for (const client of [p.provider, p.recipient, p.context?.commissioner.value ?? p.commissioner])
        if (client) clients.add(client);
    }
    const contexts = group.direct.filter((p) => p.context);
    if (!contexts.length) {
      // A different occurrence cannot supply missing context. Keep direct roles,
      // but never let the less specific account justify a project transfer.
      for (const p of all)
        proofs.push(!conditional || conditional.has(norm(p.deliverable)) ? { ...p, explicitOnly: true } : p);
      continue;
    }
    // One existing assertion must cover all the roles. Never assemble the
    // direction of a delivery by picking a party from each model response.
    const covers = all.find((p) => roles.every((k) => p[k] || all.every((q) => !q[k])));
    if (!covers) continue;
    const factKeys = [...new Set(group.facts.map((f) => f.key))].sort();
    for (const p of contexts) {
      proofs.push({
        ...p,
        project: covers.project,
        provider: covers.provider,
        recipient: covers.recipient,
        quote: covers.quote,
        ...(factKeys.length ? { factKeys } : {}),
      });
    }
  }
  return { projects: [...projects], clients: [...clients], proofs };
}

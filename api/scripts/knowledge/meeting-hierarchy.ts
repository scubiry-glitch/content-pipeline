import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import {
  discoverScopes,
  meetingFamilies,
  type SubjectClaim,
} from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { compareClient, type Clients } from '../../src/modules/meeting-notes/scope/clientHierarchy.js';
import type { RoleResult } from '../../src/modules/meeting-notes/scope/commissionRoles.js';
type Ref = { meetingId: string; scopeId: string; kind: string };
type Link = { meeting: string; scope: string };
export function hierarchyReport<T extends { covered: number }>(
  input: Clients,
  roles: RoleResult['links'],
  refs: Ref[],
  deny: ReadonlySet<string>,
  sample: string[],
  score: (ids: string[], links: Link[]) => T,
) {
  const { tree } = input;
  const open = new Set(sample.filter((id) => !score([id], []).covered));
  const valid = (r: Link) =>
    open.has(r.meeting) && tree.paths.get(r.scope)?.every((s) => !deny.has(r.meeting + ':' + s));
  const rows = input.rows.filter(valid);
  const one = <V extends Link>(xs: V[]) =>
    xs.filter((x) => xs.every((t) => x.meeting !== t.meeting || x.scope === t.scope));
  const exact = rows.filter((t) => !t.category);
  const strict = one(exact.filter((t) => t.supported));
  const parent = one(
    rows.filter(
      (t) => t.category && t.supported && !exact.some((c) => c.meeting === t.meeting && c.proofs.length),
    ),
  );
  const loose = one(exact.filter((t) => t.proofs.length > 0));
  const paired = loose.filter((t) =>
    roles.some(
      (l) =>
        l.meeting === t.meeting &&
        l.scope === t.scope &&
        t.proofs.some((p) => p.key === l.key && p.statement === l.statement),
    ),
  );
  const earlier = roles.filter((l) => open.has(l.meeting) && !deny.has(l.meeting + ':' + l.scope));
  const prior = one(
    earlier.filter(
      (l) =>
        l.direct ||
        l.claim ||
        earlier.some(
          (x) =>
            l.scope === x.scope &&
            l.meeting === x.meeting &&
            x.role === l.role &&
            x.key !== l.key &&
            x.statement !== l.statement,
        ),
    ),
  );
  // Only a verified, concrete client can change the simulated decision.
  const after = score(
    sample,
    strict.map(({ meeting, scope }) => ({ meeting, scope })),
  );
  const actual = (id: string, kind = 'client') =>
    refs
      .filter((r) => r.kind === kind && r.meetingId === id && !deny.has(r.meetingId + ':' + r.scopeId))
      .map((r) => r.scopeId);
  const measure = (xs: Link[]) => {
    const counts = { hit: 0, moreSpecific: 0, broader: 0, sibling: 0, outside: 0, unknown: 0, invalid: 0 };
    for (const x of new Map(xs.map((t) => [t.meeting + ':' + t.scope, t])).values())
      counts[compareClient(tree, x.scope, actual(x.meeting))]++;
    return counts;
  };
  const gap = {
    total: open.size,
    parentOnly: 0,
    withConcrete: 0,
    projectOnly: 0,
    noReference: 0,
    withProject: 0,
  };
  for (const id of open) {
    const clients = actual(id),
      project = actual(id, 'project').length > 0;
    if (project) gap.withProject++;
    if (!clients.length) gap[project ? 'projectOnly' : 'noReference']++;
    else if (clients.every((c) => tree.categories.has(c))) gap.parentOnly++;
    else gap.withConcrete++;
  }
  return {
    after,
    gap,
    candidates: new Set(exact.map((t) => t.meeting)).size,
    strict: measure(strict),
    single: measure(loose),
    paired: measure(paired),
    parent: measure(parent),
    prior: measure(prior),
  };
}

// Upper bound only. Isolate the effect of the existing substring veto;
// keep protected names and all concrete scopes in both catalogue passes.
export function branchAudit(
  ws: string,
  tree: Clients['tree'],
  catalog: BusinessScope[],
  docs: (BusinessMeeting & { workspace: string })[],
  claims: SubjectClaim[],
  reserved: string[],
) {
  const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase();
  const visible = docs.filter((d) => ws && d.workspace === ws && d.when && d.text.trim());
  const family = meetingFamilies(
    visible,
    new Map(visible.filter((d) => d.family).map((d) => [d.id, d.family!])),
  );
  const isolated = visible.map((d) => ({ ...d, family: family.get(d.id)! }));
  const ids = new Set(isolated.map((d) => d.id));
  const current = claims.filter((c) => c.workspaceId === ws && ids.has(c.meetingId));
  const parents = catalog.filter((s) => tree.categories.has(s.id)).map((s) => norm(s.name));
  const rest = catalog.filter((s) => !tree.categories.has(s.id));
  const labels = rest
    .flatMap((s) => [s.name, ...(s.aliases ?? [])])
    .map(norm)
    .filter((n) => n.length >= 2);
  const blocked = new Set(reserved.map(norm));
  const names = new Set(
    current
      .filter((c) => c.kind === 'client')
      .map((c) => norm(c.name))
      .filter((n) => parents.some((p) => p && p !== n && n.includes(p))),
  );
  const eligible = [...names].filter(
    (n) => !blocked.has(n) && !labels.some((k) => k.includes(n) || n.includes(k)),
  );
  const freq = (n: string, actions: boolean) =>
    new Set(
      isolated
        .filter(
          (d) =>
            norm(d.text).includes(n) &&
            (!actions ||
              d.nodes.some(
                (t) =>
                  t.sourceText &&
                  ['mn.decision', 'mn.commitment'].includes(t.kind) &&
                  norm(t.sourceText).includes(n),
              )),
        )
        .map((d) => d.family),
    ).size;
  const baseline = discoverScopes(ws, isolated, current, catalog, reserved);
  const probe = discoverScopes(ws, isolated, current, rest, reserved);
  const extra = (mode: 'arrival' | 'backfill') =>
    new Set(
      probe[mode]
        .filter(
          (t) =>
            t.kind === 'client' &&
            eligible.includes(norm(t.name)) &&
            !baseline[mode].some((o) => o.id === t.id && o.meeting === t.meeting),
        )
        .map((t) => t.meeting),
    ).size;
  return {
    mentioned: names.size,
    eligible: eligible.length,
    repeated: eligible.filter((n) => freq(n, false) >= 2).length,
    repeatedAction: eligible.filter((n) => freq(n, true) >= 2).length,
    arrival: extra('arrival'),
    backfill: extra('backfill'),
  };
}

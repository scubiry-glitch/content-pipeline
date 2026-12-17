import { spokenDirectory } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import type { BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import type { RoleResult } from '../../src/modules/meeting-notes/scope/commissionRoles.js';
import type { Worklines } from './meeting-worklines.js';
type Ref = { meetingId: string; scopeId: string; kind: string };
type Link = { meeting: string; scope: string };
type Evidence = RoleResult['links'][number];
export function commissionReport<T extends { covered: number }>(
  input: RoleResult,
  lines: Worklines,
  refs: Ref[],
  deny: ReadonlySet<string>,
  sample: string[],
  catalog: BusinessScope[],
  score: (ids: string[], links: Link[]) => T,
) {
  const live = input.links.filter(
    (l) =>
      !deny.has(l.meeting + ':' + l.scope) &&
      catalog.some((s) => s.status === 'active' && s.kind === 'client' && s.id === l.scope),
  );
  const rows = live.filter((l) => sample.includes(l.meeting));
  const byParty = (e: Evidence) => rows.filter((l) => e.meeting === l.meeting && l.scope === e.scope);
  const supported = rows.filter(
    (e) =>
      e.direct ||
      e.claim ||
      byParty(e).some((l) => l.role === e.role && l.key !== e.key && l.statement !== e.statement),
  );
  const key = (e: Link) => e.meeting + ':' + e.scope;
  const unique = (xs: Evidence[]) => [...new Map(xs.map((l) => [key(l), l])).values()];
  const gap = new Set([...new Set(rows.map((l) => l.meeting))].filter((id) => !score([id], []).covered));
  const additions = unique(
    supported.filter(
      (l) => gap.has(l.meeting) && supported.every((o) => l.meeting !== o.meeting || l.scope === o.scope),
    ),
  );
  const after = score(
    sample,
    additions.map(({ meeting, scope }) => ({ meeting, scope })),
  );
  const actual = (id: string, kind: string) =>
    refs
      .filter((r) => r.kind === kind && r.meetingId === id && !deny.has(id + ':' + r.scopeId))
      .map((r) => r.scopeId);
  const measure = (items: Evidence[]) => {
    const stats = { hit: 0, unknown: 0, other: 0 };
    for (const e of unique(items)) {
      const targets = actual(e.meeting, 'client');
      stats[!targets.length ? 'unknown' : targets.includes(e.scope) ? 'hit' : 'other']++;
    }
    return stats;
  };
  // Require the party and its direction on the actual delivery at both ends.
  // Role-consistent sources assess the hypothesis only; never vote for a project.
  const peers = { matched: 0, different: 0, unknown: 0 };
  for (const q of lines) {
    if (!sample.includes(q.meeting)) continue;
    const family = new Set<string>();
    for (const l of q.lines)
      for (const s of l.sources) {
        if (family.has(s.family)) continue;
        const matches = rows.some(
          (e) =>
            e.meeting === q.meeting &&
            e.key === l.key &&
            live.some(
              (p) =>
                p.meeting === s.meeting &&
                p.key === s.key &&
                e.role === p.role &&
                e.scope === p.scope &&
                p.terms.some((w) => e.terms.includes(w) && l.terms.includes(w)),
            ),
        );
        if (!matches) continue;
        family.add(s.family);
        const a = actual(q.meeting, 'project'),
          b = actual(s.meeting, 'project');
        peers[a.length !== 1 || b.length !== 1 ? 'unknown' : a[0] === b[0] ? 'matched' : 'different']++;
      }
  }
  const perRole = Object.fromEntries(
    ['委', '收', '验', '供'].map((role) => [role, measure(rows.filter((e) => e.role === role))]),
  );
  return {
    after,
    roles: perRole,
    all: measure(rows),
    anchored: measure(rows.filter((e) => e.claim)),
    open: measure(rows.filter((e) => gap.has(e.meeting))),
    added: measure(additions),
    peers,
  };
}

// Directory availability only. A role observed for a category is not proof
// of a particular institution. No reference or diagnostic becomes a label.
export function clientAudit(
  catalog: BusinessScope[],
  protectedNames: string[],
  parents: ReadonlyMap<string, string>,
  refs: Ref[],
  deny: ReadonlySet<string>,
  ids: string[],
) {
  const active = catalog.filter((s) => s.status === 'active' && s.kind === 'client');
  const usable = (blocked: string[]) => new Set(spokenDirectory(catalog, blocked).parties.map((p) => p.s.id));
  const safe = usable(protectedNames),
    unmasked = usable([]);
  const generic = new Set(
    active
      .filter(
        (s) =>
          !spokenDirectory([s], []).parties.length &&
          active.some((c) => c.id !== s.id && parents.get(c.id) === s.id),
      )
      .map((s) => s.id),
  );
  const activeIds = new Set(active.map((s) => s.id));
  const known = ids
    .map((id) =>
      refs
        .filter(
          (r) =>
            r.kind === 'client' &&
            r.meetingId === id &&
            activeIds.has(r.scopeId) &&
            !deny.has(id + ':' + r.scopeId),
        )
        .map((r) => r.scopeId),
    )
    .filter((v) => v.length);
  const missing = known.filter((v) => !v.some((id) => safe.has(id)));
  return {
    clients: active.length,
    usable: active.filter((s) => safe.has(s.id)).length,
    known: known.length,
    available: known.length - missing.length,
    unavailable: missing.length,
    genericParents: generic.size,
    genericParentOnly: missing.filter((v) => v.every((id) => generic.has(id))).length,
    withGenericParent: missing.filter((v) => v.some((id) => generic.has(id))).length,
    protected: missing.filter((v) => v.some((id) => unmasked.has(id))).length,
    overlapping: missing.filter((v) => v.some((id) => !unmasked.has(id) && !generic.has(id))).length,
  };
}

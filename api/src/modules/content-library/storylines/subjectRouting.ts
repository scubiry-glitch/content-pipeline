import {
  sourceIdentity,
  subjectIndex,
  subjectKey,
  type Recognition,
  type SubjectEntry,
} from '../../../kernel/registry/identity.js';
import type { ConfirmedRoute, RoutingCandidate } from './ruleRouting.js';

export type Binding =
  | { kind: 'owner' | 'related'; term: string; subjectId: string }
  | { kind: 'hint' | 'ambiguous'; term: string };

export function bindSubjects(
  index: ReturnType<typeof subjectIndex>,
  owner: string,
  terms: string[],
): Binding[] {
  return [...new Set(terms)]
    .filter((term) => subjectKey(term))
    .map((term) => {
      const { refs, conflicts } = index.scan([term], '');
      if (conflicts) return { kind: 'ambiguous', term };
      if (!refs.length) return { kind: 'hint', term };
      const subjectId = refs[0].id;
      return { kind: subjectId === owner ? 'owner' : 'related', term, subjectId };
    });
}

export function candidateResolver(ws: string, entries: SubjectEntry[], rules: ConfirmedRoute[]) {
  const index = subjectIndex(ws, entries);
  const hints = new Set(
    rules.flatMap((r) => r.bindings?.flatMap((b) => (b.kind === 'hint' ? [subjectKey(b.term)] : [])) ?? []),
  );
  return (explicit: string[], text: string, project?: string) => {
    const source =
      project && !project.startsWith('pending:') ? sourceIdentity(ws, 'project', project) : undefined;
    const identity = index.scan(explicit, text, source);
    const words = new Set(explicit.map(subjectKey));
    const body = subjectKey(text);
    // Keep only configured hits, never persist the context or pass it back into the identity index.
    const routeHints = [...hints]
      .filter((key) => words.has(key) || (key.length >= 2 && body.includes(key)))
      .sort();
    return { identity, routeHints, subjects: [...new Set(identity.refs.map((ref) => ref.name))].sort() };
  };
}

export function subjectPath(rule: ConfirmedRoute, node: RoutingCandidate) {
  if (!rule.bindings) return;
  for (const via of ['owner', 'related'] as const) {
    const hit = rule.bindings.find(
      (b) =>
        b.kind === via &&
        node.identity?.refs.some((r) => r.resolution === 'confirmed' && r.id === b.subjectId),
    );
    if (hit && 'subjectId' in hit) return { via, subjectId: hit.subjectId };
  }
  if (rule.bindings.some((b) => b.kind === 'hint' && node.routeHints?.includes(subjectKey(b.term))))
    return { via: 'hint' as const, review: true };
}

// Compatibility for untyped, pre-G10 projections. Never let map insertion order settle a collision.
export function uniqueOwners(rows: { id: string; name: string }[]) {
  const ids = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const { name, id } of rows) {
    if (ids.has(name) && ids.get(name) !== id) ambiguous.add(name);
    ids.set(name, id);
  }
  for (const name of ambiguous) ids.delete(name);
  return ids;
}

export function ownerIds(node: { identity?: Recognition; subjects: string[] }, byName: Map<string, string>) {
  return node.identity
    ? node.identity.refs.map((r) => r.id)
    : node.subjects.flatMap((s) => byName.get(s) ?? []);
}

// Retain existing name-based auto line keys when the catalog is unambiguous.
// Use explicit IDs only for colliding names, including profiles sharing a registered name.
export function boundaryNames(node: RoutingCandidate, catalog: Map<string, string>) {
  if (!node.identity) return node.subjects;
  return node.identity.refs.map((ref) =>
    catalog.get(ref.name) === ref.id ? ref.name : JSON.stringify([ref.origin, ref.id]),
  );
}

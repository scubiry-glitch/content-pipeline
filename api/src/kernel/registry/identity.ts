import type { RegistryTx } from './index.js';
import type { SubjectKind } from './subjects.js';

export const subjectKey = (v: string) => v.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export interface SubjectRef {
  workspaceId: string;
  kind: SubjectKind | 'subject';
  id: string;
  origin: 'roster' | 'scope' | 'registry' | 'inferred';
  resolution: 'local' | 'confirmed' | 'candidate';
  evidenceRefs: string[];
}

// Source IDs remain valid even without a graph mapping. A content entity is a separate namespace.
export function sourceIdentity(workspaceId: string, kind: SubjectKind, id: string): SubjectRef {
  const origin = kind === 'person' ? 'roster' : kind === 'project' ? 'scope' : 'registry';
  return {
    workspaceId,
    kind,
    id,
    origin,
    resolution: origin === 'registry' ? 'confirmed' : 'local',
    evidenceRefs: [origin + ':' + kind + ':' + id],
  };
}

export interface SubjectEntry {
  workspaceId: string;
  id: string;
  origin: 'registry' | 'inferred';
  name: string;
  aliases: readonly string[];
  sourceKeys?: readonly string[];
}
type Hit = SubjectRef & { name: string };
export interface Recognition {
  refs: Hit[];
  conflicts: number;
}

// No route terms enter this index. Resolve a mention only when all sources agree on identity.
export function subjectIndex(workspaceId: string, entries: readonly SubjectEntry[]) {
  const terms = new Map<string, Map<string, Hit>>();
  const linked = new Map<string, Hit>();
  for (const entry of entries) {
    if (entry.workspaceId !== workspaceId || !entry.id || !subjectKey(entry.name)) continue;
    const { id, origin, name } = entry;
    const ref: Hit = {
      workspaceId,
      kind: 'subject',
      id,
      origin,
      name,
      resolution: origin === 'registry' ? 'confirmed' : 'candidate',
      evidenceRefs: [origin + ':' + id],
    };
    if (origin === 'registry') for (const key of entry.sourceKeys ?? []) linked.set(key, ref);
    for (const label of [name, ...entry.aliases]) {
      const key = subjectKey(label);
      if (!key) continue;
      if (!terms.has(key)) terms.set(key, new Map());
      terms.get(key)!.set(origin + ':' + id, ref);
    }
  }
  const searchable = [...terms.keys()].filter((k) => k.length >= 2);
  function scan(explicit: string[], text: string, source?: SubjectRef): Recognition {
    const keys = new Set(explicit.map(subjectKey));
    // A short alias inside a longer company name is not a second participant.
    const body = subjectKey(text);
    const hits: { at: number; term: string }[] = [];
    for (const term of body ? searchable : [])
      for (let at = body.indexOf(term); at >= 0; at = body.indexOf(term, at + term.length))
        hits.push({ at, term });
    hits.sort((a, b) => a.at - b.at || b.term.length - a.term.length);
    let end = 0;
    for (const { at, term } of hits) {
      if (at < end) continue;
      keys.add(term);
      end = at + term.length;
    }
    const found = new Map<string, Hit>();
    if (source?.workspaceId === workspaceId) {
      const key = source.origin + ':' + source.kind + ':' + source.id;
      const target = linked.get(key);
      if (target)
        found.set('registry:' + target.id, { ...target, evidenceRefs: [...target.evidenceRefs, key] });
    }
    let conflicts = 0;
    for (const key of keys) {
      const matches = terms.get(key);
      if (!matches) continue;
      if (matches.size > 1) {
        conflicts++;
        continue;
      }
      for (const [id, ref] of matches) if (!found.has(id)) found.set(id, ref);
    }
    return { refs: [...found.values()].sort((a, b) => a.id.localeCompare(b.id)), conflicts };
  }
  return { scan };
}

// Both the registry and its consumers must follow the same workspace and role through merges.
// UNION also terminates corrupt cycles. A cycle has no confirmed endpoint.
export const resolvedRegistry = `WITH RECURSIVE resolved(origin, id, state, name, kind, merged_into) AS (
  SELECT id, id, state, name, kind, merged_into FROM kernel_registry_entries WHERE workspace_id=$1 AND (kind='topic' OR (kind='entity' AND role='subject'))
  UNION
  SELECT r.origin, e.id, e.state, e.name, e.kind, e.merged_into FROM resolved r
    JOIN kernel_registry_entries e ON e.workspace_id=$1 AND e.id=r.merged_into AND e.kind=r.kind
    AND (e.kind='topic' OR e.role='subject') WHERE r.state='merged'
)`;

const subjectAliasesSql =
  resolvedRegistry +
  `
  SELECT a.alias, r.name, r.id, r.origin, old.external_key FROM kernel_registry_aliases a JOIN resolved r ON r.origin=a.entry_id
  JOIN kernel_registry_entries old ON old.id=r.origin AND old.workspace_id=$1
  WHERE a.workspace_id=$1 AND r.kind='entity' AND r.state='confirmed'
  UNION SELECT old.name, r.name, r.id, r.origin, old.external_key FROM resolved r JOIN kernel_registry_entries old ON old.id=r.origin AND old.workspace_id=$1
  WHERE r.kind='entity' AND r.state='confirmed'`;

export async function registeredSubjects(db: RegistryTx, ws: string) {
  const { rows } = await db.query(subjectAliasesSql, [ws]);
  const subjectOrigins = new Map<string, string>();
  const entries = new Map<string, SubjectEntry & { aliases: string[]; sourceKeys: string[] }>();
  for (const { id, name, alias, origin, external_key } of rows) {
    if (!id || !name) continue;
    subjectOrigins.set(origin ?? id, id);
    if (!entries.has(id))
      entries.set(id, { workspaceId: ws, id, name, aliases: [], origin: 'registry', sourceKeys: [] });
    const entry = entries.get(id)!;
    if (alias && alias !== name) entry.aliases.push(alias);
    if (external_key) entry.sourceKeys.push(external_key);
  }
  return { entries: [...entries.values()], subjectOrigins };
}

export type SourceProjection = SubjectRef & {
  graph?: { resolution: 'confirmed' | 'candidate' | 'ambiguous'; ids: string[] };
};

// A source ID can be explicitly referenced by a registry external key. A spelling alone is only a lead.
export async function sourceProjection(db: RegistryTx, ws: string) {
  const { entries } = await registeredSubjects(db, ws);
  const index = subjectIndex(ws, entries);
  return (kind: SubjectKind, id: string, name: string, aliases: string[]): SourceProjection => {
    const local = sourceIdentity(ws, kind, id);
    const target = index.scan([], '', local).refs[0]?.id;
    if (target) return { ...local, graph: { resolution: 'confirmed', ids: [target] } };
    const { refs, conflicts } = index.scan([name, ...aliases], '');
    const ids = refs.map((r) => r.id);
    if (conflicts || ids.length > 1) return { ...local, graph: { resolution: 'ambiguous', ids: [] } };
    return ids.length ? { ...local, graph: { resolution: 'candidate', ids } } : local;
  };
}

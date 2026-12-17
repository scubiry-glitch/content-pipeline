// A read projection over already resolved identities. Scope membership and business roles are independent.
export type SubjectKind = 'person' | 'company' | 'organization' | 'project';
export type Subject = {
  workspaceId: string;
  kind: SubjectKind;
  id: string;
  name: string;
  aliases: readonly string[];
};
const normalized = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
export function subjectDirectory(workspaceId: string, entries: readonly Subject[]) {
  const byKind = new Map<SubjectKind, Map<string, Subject>>();
  const names = new Map<string, Map<string, Subject>>();
  for (const entry of entries) {
    if (entry.workspaceId !== workspaceId || !entry.id) continue;
    if (!byKind.has(entry.kind)) byKind.set(entry.kind, new Map());
    byKind.get(entry.kind)!.set(entry.id, entry);
    for (const raw of [entry.name, ...entry.aliases]) {
      const key = normalized(raw);
      if (!key) continue;
      if (!names.has(key)) names.set(key, new Map());
      names.get(key)!.set(entry.kind + ':' + entry.id, entry);
    }
  }
  return {
    get: (kind: SubjectKind, id: string) => byKind.get(kind)?.get(id),
    resolve: (kind: SubjectKind | 'institution', raw: string) => {
      const matches = Array.from(names.get(normalized(raw))?.values() ?? []).filter((e) =>
        kind === 'institution' ? e.kind === 'company' || e.kind === 'organization' : e.kind === kind,
      );
      return matches.length === 1 ? matches[0] : undefined;
    },
  };
}

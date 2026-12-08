import { registryGraphCatalog, type RegistryTx } from '../../../kernel/registry/index.js';

/** Imported names remain a fallback for pre-registry configurations. Explicit UUID assignments take precedence. */
export async function readGraphDomains(db: RegistryTx, ws: string, used: Set<string>) {
  const catalog = await registryGraphCatalog(db, ws);
  const subjects = catalog.filter((s) => s.role === 'subject');
  const registered = catalog.filter((s) => s.role === 'domain');
  const { rows } = await db.query(
    `SELECT external_id AS id,kind,data,entry_id,subject_id FROM content_dashboard_config
    WHERE workspace_id=$1 AND kind IN ('domain','override') ORDER BY external_id,kind`,
    [ws],
  );
  const imported = rows.filter((r) => r.kind === 'domain');
  const overrides = rows.filter((r) => r.kind === 'override');
  const domains = imported.map((d) => ({
    id: String(d.id),
    name: registered.find((r) => r.id === d.entry_id)?.name ?? String(d.data.name ?? d.id),
    registryId: d.entry_id as string | null,
    names: (d.data.subjects ?? []) as string[],
  }));
  for (const r of registered)
    if (!domains.some((d) => d.registryId === r.id)) {
      domains.push({ id: r.id, name: r.name, registryId: r.id, names: [] });
    }
  const byName = new Map<string, Set<string>>();
  for (const s of subjects)
    for (const name of s.names) {
      const ids = byName.get(name) ?? new Set<string>();
      ids.add(s.id);
      byName.set(name, ids);
    }
  function owns(name: string, id: string) {
    const ids = byName.get(name);
    return ids?.size === 1 && ids.has(id);
  }
  const tree = domains
    .map((d) => ({
      id: d.id,
      name: d.name,
      subjectIds: subjects
        .filter((s) => {
          if (!used.has(s.id)) return false;
          if (s.domainId) return d.registryId === s.domainId;
          const override = overrides.find((r) => r.subject_id === s.id || (!r.subject_id && owns(r.id, s.id)));
          if (override) return override.data.domainId === d.id;
          return d.names.some((n) => owns(n, s.id));
        })
        .map((s) => s.id)
        .sort(),
    }))
    .filter((d) => d.subjectIds.length);
  return {
    tree,
    subjects: subjects.map(({ id, name }) => ({ id, name })),
    domains: registered.map(({ id, name }) => ({ id, name })),
  };
}

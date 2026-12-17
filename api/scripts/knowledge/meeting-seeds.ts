import type { projectSeeds } from '../../src/modules/meeting-notes/scope/projectSeeds.js';
type Reference = { meetingId: string; kind: string; scopeId: string };
export function seedReport(
  rows: ReturnType<typeof projectSeeds>,
  sample: string[],
  refs: Reference[],
  deny: ReadonlySet<string>,
  catalog: { id: string; createdAt?: string; kind: string }[],
) {
  const available = new Set(sample);
  const dates = new Map(catalog.filter((s) => s.kind === 'project').map((s) => [s.id, s.createdAt]));
  const labels = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.kind !== 'project' || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const group = labels.get(r.meetingId) ?? new Set<string>();
    group.add(r.scopeId);
    labels.set(r.meetingId, group);
  }
  const label = (id: string) => {
    const group = labels.get(id);
    return group?.size === 1 ? [...group][0] : undefined;
  };
  const measure = (mode: 'paired' | 'seed') => {
    const out = { same: 0, different: 0, unknown: 0, preCreation: 0, preCreationDifferent: 0 };
    for (const t of rows) {
      const source = t[mode];
      if (!available.has(t.meeting) || !source) continue;
      const a = label(t.meeting),
        b = label(source.meeting);
      if (!a || !b) {
        out.unknown++;
        continue;
      }
      out[a === b ? 'same' : 'different']++;
      const date = dates.get(a);
      if (date && date >= t.when) out[a === b ? 'preCreation' : 'preCreationDifferent']++;
    }
    return out;
  };
  return { paired: measure('paired'), seed: measure('seed') };
}

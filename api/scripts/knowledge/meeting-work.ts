import type { BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { planWork, type workEvidence } from '../../src/modules/meeting-notes/scope/workProfiles.js';
import type { businessReport } from './meeting-report.js';
import type { replayTasks } from './meeting-continuity.js';
import type { Growth } from './meeting-discovery.js';

type Choice = { meeting: string; scope: string };
export function mergeWork(base: Choice[], added: Choice[], scopes: BusinessScope[]) {
  const projects = new Set(scopes.filter((s) => s.kind === 'project').map((s) => s.id));
  const merged = [...base];
  for (const { meeting, scope } of added) {
    if (
      merged.some(
        (t) => t.meeting === meeting && (t.scope === scope || (projects.has(t.scope) && projects.has(scope))),
      )
    )
      continue;
    merged.push({ meeting, scope });
  }
  return merged;
}

export function workSample(ids: string[], rows: ReturnType<typeof workEvidence>, known: ReadonlySet<string>) {
  const measure = (sample: string[]) => {
    const visible = new Set(sample);
    const eligible = rows.filter((m) => visible.has(m.id));
    return {
      records: visible.size,
      eligible: eligible.length,
      typed: eligible.filter((t) => t.identities.length).length,
      objects: eligible.filter((t) => t.work.length).length,
    };
  };
  const gapIds = ids.filter((id) => !known.has(id));
  return { all: measure(ids), gap: measure(gapIds), gapIds };
}

export function evaluateWork(
  ws: string,
  ids: string[],
  input: { rows: ReturnType<typeof workEvidence>; reserved: string[]; protectedNames: string[] },
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  tasks: Awaited<ReturnType<typeof replayTasks>>,
  report: ReturnType<typeof businessReport>,
  refs: { meetingId: string; scopeId: string; kind: string }[],
  growth: { arrival: Growth; backfill: Growth },
) {
  const { rows, reserved, protectedNames } = input;
  const known = new Set(refs.filter((t) => !deny.has(t.meetingId + ':' + t.scopeId)).map((t) => t.meetingId));
  const audit = (first: boolean) => {
    const pass = first ? tasks.arrival : tasks.cold;
    const { links, groups } = planWork(ws, rows, catalog, deny, reserved, protectedNames, pass.ranks, first);
    const merged = mergeWork(pass.choices, links, catalog);
    const fresh = merged.slice(pass.choices.length);
    const prev = first ? growth.arrival : growth.backfill;
    const extra = [
      ...prev,
      ...groups.filter((g) => !prev.some((t) => t.meeting === g.meeting && t.id === g.id)),
    ];
    const compare = (kind: string) => {
      const stats = { matched: 0, different: 0, unverified: 0 };
      for (const t of fresh) {
        if (!catalog.some((s) => s.kind === kind && s.id === t.scope)) continue;
        const actual = refs.filter((r) => r.meetingId === t.meeting && r.kind === kind);
        if (!actual.length) stats.unverified++;
        else if (actual.some((r) => r.scopeId === t.scope)) stats.matched++;
        else stats.different++;
      }
      return stats;
    };
    return {
      stats: {
        links: links.length,
        typed: links.filter((l) => l.facts.length).length,
        groups: groups.length,
        project: compare('project'),
        client: compare('client'),
      },
      score: (ids: string[], withDiscovery = false) =>
        report(ids, first, merged, pass.ranks, withDiscovery ? extra : groups),
    };
  };
  const arrival = audit(true),
    back = audit(false);
  const { all, gap, gapIds } = workSample(ids, rows, known);
  return {
    stats: {
      ...all,
      first: arrival.stats,
      back: back.stats,
      unreferenced: {
        ...gap,
        first: arrival.score(gapIds).covered,
        back: back.score(gapIds).covered,
      },
    },
    reports: (ids: string[]) => ({
      workFirst: arrival.score(ids),
      workBack: back.score(ids),
      combinedFirst: arrival.score(ids, true),
      combinedBack: back.score(ids, true),
    }),
  };
}

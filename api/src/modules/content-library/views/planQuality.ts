import { sourceKey } from '../storylines/aggregation.js';
import type { Operation, PlanItem } from '../storylines/indexPlan.js';
import type { LineFact } from '../storylines/issues.js';
import type { planCatalog } from './indexPlan.js';
import { actionable, focusThreads } from './storylineFocus.js';
import type { trackEvidence } from './storylinePerspectives.js';

type Catalog = Awaited<ReturnType<typeof planCatalog>>;
type Evidence = Pick<Awaited<ReturnType<typeof trackEvidence>>, 'tracks' | 'families' | 'edges'>;

// Project only the facts that survived the scope, editorial exclusions and bundle filters.
// Track ids contain the signal subtype, whereas the source keys use meeting_signal.
export function prioritize(entries: { info: PlanItem; keys: string[] }[], evidence: Evidence) {
  const { tracks, edges, families } = evidence;
  const facts = new Map<string, LineFact>();
  for (const t of tracks)
    for (const f of t.facts) {
      const id = f.id.slice(f.kind.length + 1);
      const key = sourceKey({ kind: f.kind === 'question' ? 'meeting_question' : 'meeting_signal', id });
      facts.set(key, {
        id,
        kind: f.kind as LineFact['kind'],
        meetingId: f.meetingId,
        at: f.at ?? null,
        state: f.state ?? undefined,
        text: f.text,
        project: f.project,
      });
    }
  const lines = entries.map(({ info, keys }) => ({
    lineId: String(info.id),
    label: info.title,
    facts: keys.flatMap((k) => facts.get(k) ?? []),
  }));
  const threads = focusThreads(lines, [], edges, families);
  const ranked = new Map(threads.items.map((t) => [t.id, t]));
  const projects = new Map<number, string[]>();
  for (const [i, line] of lines.entries()) {
    const info = entries[i].info;
    const row = ranked.get(line.lineId);
    projects.set(info.id, [...new Set(line.facts.flatMap((f) => (f.project ? [f.project] : [])))].sort());
    if (row) {
      info.meetings = row.meetings;
      info.focus = row.events.length ? 'change' : row.primary ? 'ongoing' : 'discussion';
      const event = row.events[0];
      if (event) info.change = event.rel;
      const fact = event
        ? row.facts.find((f) => f.kind + ':' + f.id === event.to)
        : row.primary
          ? row.facts.find(actionable)
          : undefined;
      if (fact) info.focusEvidence = fact.text.slice(0, 80);
    }
  }
  return projects;
}

export function directoryProfile(items: PlanItem[]) {
  const index = items.filter((i) => i.indexed);
  const sizes = index.map((i) => i.count).sort((a, b) => a - b);
  const middle = Math.floor(sizes.length / 2);
  const medianNodes = sizes.length ? (sizes[middle] + sizes[Math.floor((sizes.length - 1) / 2)]) / 2 : 0;
  const groups = new Set(index.flatMap((i) => (i.group ? [i.group] : [])));
  return {
    indexed: index.length,
    groups: groups.size,
    grouped: index.filter((i) => i.group).length,
    medianNodes,
  };
}

type Basis = { keys: string[]; projects: string[] };
export function assess(
  mode: Operation['mode'],
  sources: Basis[],
  target: Basis | undefined,
  added: number,
  index: Basis[],
) {
  if (mode === 'pin' || mode === 'keep') return [];
  if (mode === 'archive') return ['将从共享目录移出，请核对仍在使用的索引'];
  const warnings: string[] = [];
  if (target && !added) warnings.push('目标没有新增证据，仅建立后续订阅，原索引仍保留');
  const group = target ? [...sources, target] : sources;
  const disjoint = (a: Basis, b: Basis) =>
    a.projects.length && b.projects.length && !a.projects.some((p) => b.projects.includes(p));
  if (group.some((a, i) => group.slice(i + 1).some((b) => disjoint(a, b))))
    warnings.push('存在项目不相交的来源，请核对是否属于同一交付');
  if (mode === 'create') {
    const keys = new Set(sources.flatMap((s) => s.keys));
    if (
      index.some((e) => {
        if (e.keys.length < keys.size) return false;
        const old = new Set(e.keys);
        return [...keys].every((k) => old.has(k));
      })
    )
      warnings.push('已有单条索引覆盖全部证据，请核对是否重复建线');
  }
  if (target && sources.some((s) => !s.projects.length || !target.projects.length))
    warnings.push('部分来源缺少项目依据，请核对归属');
  return warnings;
}

// Comparison is local only. Do not put the earlier answer into the independent prompt.
function signature(o: Operation) {
  return JSON.stringify([
    o.mode,
    [...o.sources].sort((a, b) => a - b),
    'target' in o ? o.target : null,
    'terms' in o ? [...o.terms].sort() : null,
    'group' in o ? o.group : null,
  ]);
}
export function comparePlans(ops: Operation[], other: Operation[]) {
  const signatures = new Set(other.map(signature));
  const used = new Set(other.flatMap((o) => o.sources));
  return ops.map((o) =>
    signatures.has(signature(o)) ? 'same' : o.sources.some((id) => used.has(id)) ? 'different' : 'single',
  );
}

export function studyPacket(c: Catalog, selected: number[], read: number[]) {
  if (
    read.some(
      (id) => !c.items[id - 1] || (selected.length && !selected.includes(id) && !c.items[id - 1].indexed),
    )
  )
    return;
  return read.map((id) => ({
    id,
    evidence: c.entries[id - 1].keys
      .map((k) => {
        const n = c.p.nodeByKey.get(k)!;
        return [n.at?.slice(0, 10) ?? '', n.title] as const;
      })
      .sort(([a], [b]) => a.localeCompare(b)),
  }));
}

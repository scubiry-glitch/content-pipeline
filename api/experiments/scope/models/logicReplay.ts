import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { logicSnapshotSchema, restoreLogic, type LogicSnapshot } from '../../../src/modules/meeting-notes/runs/staged/stageLogic.js';
import { evolutionFamilies, evolutionGraph, type EvolutionInput } from '../../../scripts/knowledge/scope/evolutionGraph.js';

type Endpoint = EvolutionInput['nodes'][number] & { text?: string; turns?: number[]; live?: boolean };
export type LogicInput = Omit<EvolutionInput, 'runs' | 'nodes'> & {
  nodes: Endpoint[];
  records: {
    workspace: string;
    meeting: string;
    at: string;
    first: boolean;
    last: boolean;
    logic?: unknown;
  }[];
};

type GroundedClaim<K = LogicSnapshot['kind']> = {
  workspace: string;
  meeting: string;
  at: string;
  from: string;
  to: string;
  rel: K;
  transfer?: { item: string; effective: string };
};
export type GroundedDependency = GroundedClaim<'branch_of' | 'depends_on'>;

// Explicit claims only. A shared parent, a timeline or a prior dispute never supplies a missing claim.
export function replayLogic<T = undefined>(
  input: LogicInput,
  compare?: (pairs: { meeting: string; prior: string }[]) => T,
  onClaim?: (first: boolean, edge: GroundedClaim) => void,
) {
  const { workspace } = input;
  const docs = input.docs.filter((d) => d.workspace === workspace);
  const byId = new Map(docs.map((d) => [d.id, d]));
  const families = evolutionFamilies(docs);
  const records = input.records.filter((r) => r.workspace === workspace && byId.has(r.meeting));
  const paths = evolutionGraph({ ...input, runs: new Map() }, false).filter((p) => p.ids.length === 1);
  const superseded = new Set(paths.filter((p) => p.relations[0] === 'supersedes').map((p) => p.end));
  const turns = new Map<string, string[]>();
  function speech(id: string) {
    if (!turns.has(id))
      turns.set(
        id,
        buildStage0({ content: byId.get(id)!.text }).turns.map((t) => t.text),
      );
    return turns.get(id)!;
  }
  const items = input.nodes.flatMap((n) => {
    const d = byId.get(n.meeting);
    if (!d || n.workspace !== workspace || !n.text || !Array.isArray(n.turns) || !n.turns.length) return [];
    return [{ ...n, day: d.day, label: n.key, text: n.text, turns: n.turns }];
  });
  const endpoints = new Map(items.map((n) => [n.key, n]));
  function evaluate(first: boolean) {
    const rows = records.filter((r) => (first ? r.first : r.last));
    let snapshots = 0,
      claims = 0,
      grounded = 0,
      meetings = 0,
      openConflicts = 0;
    const pairs = new Map<LogicSnapshot['kind'], { meeting: string; prior: string }[]>();
    for (const row of rows) {
      const parsed = logicSnapshotSchema.safeParse(row.logic);
      if (!parsed.success) continue;
      snapshots++;
      claims += parsed.data.length;
      if (!parsed.data.length) continue;
      const d = byId.get(row.meeting)!;
      const known = (at: string) => !first || !!(row.at && at && at <= row.at);
      if (!known(d.when)) continue;
      const eligible = items.filter((n) => known(n.at) && known(byId.get(n.meeting)!.when));
      const restored = restoreLogic(
        {
          workspace,
          meeting: d.id,
          day: d.day,
          turns: speech(d.id),
          current: eligible.filter((n) => n.meeting === d.id),
          history: eligible.filter((n) => n.day < d.day && families.get(n.meeting) !== families.get(d.id)),
        },
        parsed.data,
      );
      const transfers = new Map<(typeof restored)[number], GroundedClaim['transfer']>();
      const bilateral = restored.filter((c) => {
        const n = endpoints.get(c.dst)!;
        const body = speech(n.meeting);
        const turns = n.turns.filter(
          (t) =>
            Number.isInteger(t) &&
            t > 0 &&
            body[t - 1]?.includes(c.old) &&
            !body[t - 1].includes('<!--') &&
            !body[t - 1].includes('-->'),
        );
        const { item, effective } = c;
        if (c.kind === 'handover_from' && item && effective && turns.some((t) => body[t - 1].includes(item)))
          transfers.set(c, { item, effective });
        return turns.length > 0;
      });
      // Partial joins can silently omit an entire branch. Reject joins if the original set cannot be reconstructed.
      const joins = (xs: { kind: string }[]) => xs.filter((x) => x.kind === 'merges_from').length;
      const complete = joins(bilateral) === joins(parsed.data);
      const before = grounded;
      for (const c of bilateral) {
        if (c.kind === 'merges_from' && !complete) continue;
        if (c.kind === 'conflicts_with') {
          if (
            paths.some(
              (p) =>
                p.start === c.src &&
                p.end === c.dst &&
                ['supersedes', 'reaffirms', 'same_as'].includes(p.relations[0]) &&
                (!first ||
                  input.edges.some((e) => e.workspace === workspace && e.id === p.ids[0] && known(e.at))),
            )
          )
            continue;
          // Live flags describe the current snapshot. Never read them for historical decisions.
          if (
            !first &&
            [c.src, c.dst].every((key) => endpoints.get(key)?.live === true && !superseded.has(key))
          )
            openConflicts++;
        }
        onClaim?.(first, {
          workspace,
          meeting: d.id,
          at: row.at,
          from: c.src,
          to: c.dst,
          rel: c.kind,
          ...(transfers.has(c) ? { transfer: transfers.get(c) } : {}),
        });
        grounded++;
        const group = pairs.get(c.kind) ?? [];
        group.push({ meeting: d.id, prior: endpoints.get(c.dst)!.meeting });
        pairs.set(c.kind, group);
      }
      if (grounded > before) meetings++;
    }
    return {
      runs: rows.length,
      snapshots,
      claims,
      grounded,
      meetings,
      kinds: Object.fromEntries([...pairs].map(([kind, rows]) => [kind, rows.length])),
      byProject: compare
        ? Object.fromEntries([...pairs].map(([kind, rows]) => [kind, compare(rows)]))
        : undefined,
      ...(first ? {} : { openConflicts }),
    };
  }
  return { first: evaluate(true), back: evaluate(false) };
}

import {
  DEFAULT_RECALL_OPTIONS,
  KIND_SPECS,
  selectCandidates,
  type RecallAnchor,
  type RecallCandidate,
  type RecallKind,
  type SelectedCandidate,
} from '../../src/modules/meeting-notes/runs/staged/stage2Recall.js';
import { freezeStack } from '../../scripts/knowledge/meeting-stack.js';
type Base = Parameters<typeof freezeStack>[0];
type Doc = Base['docs'][number] & {
  day: string;
  attendees: { person: string; at: string | null }[];
  entities: { id: string; name: string }[];
};
type Edge = { workspace: string; meeting: string; prior: string; target: string; at?: string };
export type RecallInput = Omit<Base, 'docs'> & { docs: Doc[]; edges: Edge[] };
export type StageRow = {
  mid: string;
  workspace: string;
  id: string;
  kind: RecallKind;
  text: string;
  actor: string | null;
  raw: string | null;
  entities: string[];
  nodeScope: string | null;
  open: boolean;
  at: string;
  staged: boolean;
};
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const key = (r: RecallCandidate) => r.nodeType + ':' + r.id;
const rowKey = (r: StageRow) => KIND_SPECS[r.kind].nodeType + ':' + r.id;
const family = (d: Doc) => d.family || d.id;
const byScore = (a: SelectedCandidate, b: SelectedCandidate) =>
  b.score - a.score || (b.meetingDate ?? '').localeCompare(a.meetingDate ?? '');
const isAnchor = (r: StageRow) =>
  r.staged && ['decision', 'commitment', 'question', 'assumption'].includes(r.kind);
function anchor(d: Doc, rows: StageRow[], first: boolean): RecallAnchor {
  const nodes = rows.filter(isAnchor);
  const actors = nodes.filter((r) => r.kind !== 'assumption');
  return {
    meetingId: d.id,
    workspaceId: d.workspace,
    meetingDate: d.day,
    scopeIds: [],
    personIds: uniq([
      ...actors.flatMap((r) => (r.actor ? [r.actor] : [])),
      ...d.attendees.flatMap((a) => (!first || (a.at && a.at < d.when) ? [a.person] : [])),
    ]),
    rawNames: uniq(actors.flatMap((r) => (!r.actor && r.raw ? [r.raw] : []))),
    entityIds: uniq(d.entities.map((e) => e.id)),
    entityNames: uniq(d.entities.map((e) => e.name).filter((s) => s.length >= 2)),
    texts: uniq(nodes.map((r) => r.text.trim()).filter(Boolean)),
  };
}
function candidate(r: StageRow, d: Doc): RecallCandidate {
  return {
    kind: r.kind,
    id: r.id,
    text: r.text,
    nodeType: KIND_SPECS[r.kind].nodeType,
    workspaceId: r.workspace,
    meetingId: d.id,
    meetingDate: d.day,
    personIds: r.actor ? [r.actor] : [],
    rawNames: r.raw ? [r.raw] : [],
    entityIds: r.entities,
    scopeIds: [],
    extra: {},
  };
}
type Picks = ReturnType<typeof freezeStack>['guarded'];
type Label = { kind: 'project' | 'client'; id: string; novel: false };
function counters() {
  return {
    total: 0,
    time: 0,
    window: 0,
    missing: 0,
    closed: 0,
    lateNode: 0,
    capped: 0,
    neither: 0,
    shared: 0,
    scopeOnly: 0,
    blindOnly: 0,
  };
}
type Status = Exclude<keyof ReturnType<typeof counters>, 'total'>;
function coldCounters() {
  return {
    chosen: 0,
    hit: 0,
    before: 0,
    shared: 0,
    blindOnly: 0,
    scopeOnly: 0,
    neither: 0,
    unavailable: 0,
    beforeBlind: 0,
  };
}
const dayMs = 86400000;
export function stageRecallStudy(input: RecallInput, rows: StageRow[], options = DEFAULT_RECALL_OPTIONS) {
  const { score, active, refs } = freezeStack(input, [], false);
  const docs = input.docs.filter((d) => d.workspace === input.workspace);
  const byId = new Map(docs.map((d) => [d.id, d]));
  const times = new Map(docs.map((d) => [d.id, Date.parse(d.day)]));
  const nodes = rows.filter((r) => r.workspace === input.workspace && byId.has(r.mid) && r.text.trim());
  nodes.sort((a, b) => times.get(b.mid)! - times.get(a.mid)! || a.id.localeCompare(b.id));
  const local = new Map(docs.map((d) => [d.id, nodes.filter((t) => t.mid === d.id)]));
  const bindings = new Map(docs.map((d) => [d.id, refs.filter((r) => r.meetingId === d.id)]));
  const edges = input.edges
    .filter((e) => e.workspace === input.workspace && byId.has(e.meeting) && byId.has(e.prior))
    // The last copy wins when indexing by source node. Keep known times ahead of missing ones in priority.
    .sort((a, b) => Number(!!a.at) - Number(!!b.at) || (b.at ?? '').localeCompare(a.at ?? ''));
  const earliest = new Map<string, string>();
  for (const doc of docs
    .filter((d) => d.when)
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id))) {
    if (!earliest.has(family(doc))) earliest.set(family(doc), doc.id);
  }
  function replay(mode: 'first' | 'atStage' | 'ready' | 'back') {
    const first = mode !== 'back';
    const signals = { personOnly: 0, entityOnly: 0, textOnly: 0, mixed: 0 };
    const proof = counters(),
      cold = coldCounters();
    const blind: Picks = new Map(),
      repeat: Picks = new Map(),
      corroborated: Picks = new Map();
    const pool = {
      meetings: docs.length,
      anchors: 0,
      advanced: 0,
      selected: 0,
      changed: 0,
      shared: 0,
      blindOnly: 0,
      scopeOnly: 0,
    };
    const selected = new Map<string, SelectedCandidate[]>();
    for (const d of docs) {
      const query = anchor(d, local.get(d.id)!, first);
      const time = times.get(d.id)!;
      const eligible = (s: Doc) =>
        family(s) !== family(d) &&
        times.get(s.id)! < time &&
        (!first || !!(s.when && d.when && s.when < d.when));
      const inWindow = (s: Doc) => times.get(s.id)! >= time - options.windowDays * dayMs;
      // Change only the prior node clock. Never advance source admission or label availability.
      const start = local
        .get(d.id)!
        .filter(isAnchor)
        .map((r) => r.at)
        .filter(Boolean)
        .sort()[0];
      const cutoff = mode === 'atStage' && d.when && start > d.when ? start : d.when;
      if (cutoff !== d.when) pool.advanced++;
      const ready = (row: StageRow) => !first || mode === 'ready' || !!(row.at && row.at < cutoff);
      const counts = new Map<string, number>();
      const source: StageRow[] = [];
      for (const r of nodes) {
        const s = byId.get(r.mid)!;
        if (!r.open || !eligible(s) || !inWindow(s) || !ready(r)) continue;
        const n = counts.get(r.kind) ?? 0;
        if (n >= options.poolPerKind) continue;
        counts.set(r.kind, n + 1);
        source.push(r);
      }
      const candidates = source.map((r) => candidate(r, byId.get(r.mid)!));
      const signal =
        query.personIds.length + query.rawNames.length + query.entityIds.length + query.texts.length;
      if (signal) pool.anchors++;
      const independent = signal ? selectCandidates(query, candidates, options) : [];
      selected.set(d.id, independent);
      for (const { reasons } of independent) {
        if (reasons.length > 1) signals.mixed++;
        else if (reasons.includes('person')) signals.personOnly++;
        else if (reasons.includes('entity')) signals.entityOnly++;
        else if (reasons.includes('text')) signals.textOnly++;
      }
      // Positive control deliberately reveals present-day labels. Its output
      // can measure leakage but can never propose a binding.
      const current = (id: string) => bindings.get(id)!.map((r) => r.scopeId);
      const exposed = current(d.id);
      const boosted =
        !exposed.length || !signal
          ? independent
          : selectCandidates(
              { ...query, scopeIds: exposed },
              candidates.map((t, i) => {
                const sid = source[i].nodeScope;
                return {
                  ...t,
                  scopeIds: [...current(t.meetingId), ...(sid && active.has(sid) ? [sid] : [])],
                };
              }),
              options,
            );
      const off = new Set(independent.map(key)),
        on = new Set(boosted.map(key));
      if (off.size) pool.selected++;
      if (off.size !== on.size || [...off].some((k) => !on.has(k))) pool.changed++;
      for (const id of off) pool[on.has(id) ? 'shared' : 'blindOnly']++;
      for (const id of on) if (!off.has(id)) pool.scopeOnly++;
      const status = (e: Edge): Status => {
        const s = byId.get(e.prior)!;
        if (!eligible(s)) return 'time';
        if (!inWindow(s)) return 'window';
        const row = local.get(e.prior)!.find((r) => rowKey(r) === e.target);
        if (!row) return 'missing';
        if (!row.open) return 'closed';
        if (!ready(row)) return 'lateNode';
        if (!source.includes(row)) return 'capped';
        return off.has(e.target)
          ? on.has(e.target)
            ? 'shared'
            : 'blindOnly'
          : on.has(e.target)
            ? 'scopeOnly'
            : 'neither';
      };
      const proofs = [
        ...new Map(
          edges.filter((e) => e.meeting === d.id).map((e) => [JSON.stringify([e.prior, e.target]), e]),
        ).values(),
      ];
      for (const e of proofs) {
        proof.total++;
        proof[status(e)]++;
      }
      if (first) {
        const targets = bindings.get(d.id)!;
        const created = targets.map((r) => active.get(r.scopeId)?.createdAt);
        if (!targets.length || created.some((t) => t && t < d.when)) continue;
        const ordered = proofs
          .filter((e) => eligible(byId.get(e.prior)!) && earliest.get(family(byId.get(e.prior)!)) === e.prior)
          .sort((a, b) => times.get(b.prior)! - times.get(a.prior)!);
        const winner = ordered[0];
        if (
          !winner ||
          ordered.some((e) => e.prior !== winner.prior && times.get(e.prior) === times.get(winner.prior))
        )
          continue;
        cold.chosen++;
        if (!current(winner.prior).some((x) => exposed.includes(x))) continue;
        cold.hit++;
        const same = ordered.filter((e) => e.prior === winner.prior);
        const before = (e: Edge) => !!e.at && created.every((x) => x && e.at! < x);
        if (same.some(before)) cold.before++;
        if (same.some((e) => before(e) && off.has(e.target))) cold.beforeBlind++;
        const got = (ids: Set<string>) => same.some((e) => ids.has(e.target));
        if (got(off)) cold[got(on) ? 'shared' : 'blindOnly']++;
        else if (got(on)) cold.scopeOnly++;
        else cold[same.some((e) => status(e) === 'neither') ? 'neither' : 'unavailable']++;
      }
    }
    // Only frozen unboosted nodes can vote. One vote per independent source,
    // never from the target or its versions. Do not use the target to pick a kind.
    for (const d of docs) {
      const sources = docs.filter(
        (s) =>
          family(s) !== family(d) &&
          times.get(s.id)! < times.get(d.id)! &&
          (!first || !!(s.when && s.when < d.when)),
      );
      const history = new Map<string, Label[] | null>();
      for (const s of sources) {
        const labels = bindings
          .get(s.id)!
          .flatMap((r) => {
            const scope = active.get(r.scopeId)!;
            if (first && (!scope.createdAt || scope.createdAt >= d.when || !r.boundAt || r.boundAt >= d.when))
              return [];
            return [{ kind: scope.kind, id: r.scopeId, novel: false as const }];
          })
          .sort((a, b) => a.id.localeCompare(b.id));
        if (!labels.length) continue;
        const prior = history.get(family(s));
        history.set(
          family(s),
          prior !== undefined && JSON.stringify(prior) !== JSON.stringify(labels) ? null : labels,
        );
      }
      const vote = (matches: SelectedCandidate[], out: Picks, min: number) => {
        const seen = new Set<string>();
        const support = new Map<string, { label: Label; mass: number; n: number }>();
        for (const c of matches) {
          const f = family(byId.get(c.meetingId)!);
          if (seen.has(f)) continue;
          seen.add(f);
          const labels = history.get(f);
          if (!labels?.length) continue;
          for (const label of labels) {
            const t = support.get(label.id) ?? { label, mass: 0, n: 0 };
            t.mass += c.score / labels.length;
            t.n++;
            support.set(label.id, t);
          }
        }
        const [one, two] = [...support.values()].sort((a, b) => b.mass - a.mass);
        if (
          !one ||
          one.n < min ||
          (two && one.mass - two.mass <= 1e-9) ||
          input.deny.has(d.id + ':' + one.label.id)
        )
          return;
        out.set(d.id, [one.label]);
      };
      const list = selected.get(d.id)!.sort(byScore);
      vote(list, blind, 1);
      vote(list, repeat, 2);
      vote(
        list.filter(
          (t) => t.reasons.includes('text') && t.reasons.some((r) => r === 'person' || r === 'entity'),
        ),
        corroborated,
        1,
      );
    }
    return {
      pool,
      signals,
      proof,
      cold,
      blind: score(blind),
      repeat: score(repeat),
      corroborated: score(corroborated),
    };
  }
  return { first: replay('first'), atStage: replay('atStage'), ready: replay('ready'), back: replay('back') };
}

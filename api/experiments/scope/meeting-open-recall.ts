import { businessMemory, type LocalEncoder } from './models/businessMemory.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import type { EvolutionInput } from '../../scripts/knowledge/scope/evolutionGraph.js';
import { directHistory } from './meeting-relation-history.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';
import { transcriptMentions } from '../../scripts/knowledge/meeting-project-recall.js';

type PickSet = { best?: string; top: string[] };
function ranked(scores: Map<string, number>): PickSet {
  const order = [...scores].filter(([, s]) => s > 0).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const cutoff = order[3]?.[1] ?? 0;
  return {
    best: order[0]?.[1] !== order[1]?.[1] ? order[0]?.[0] : undefined,
    top: order
      .slice(0, 3)
      .filter(([, s]) => s > cutoff)
      .map(([id]) => id),
  };
}

// Each part of the current meeting searches the entire visible prefix. A
// match worth remembering must stand out from that part's ordinary matches.
// Repeated passages in a source cannot cast additional votes.
export function windowPicks(query: number[][], sources: Map<string, number[][]>): PickSet {
  const scores = new Map<string, number>();
  const entries = [...sources].filter(([, chunks]) => chunks.length).sort(([a], [b]) => a.localeCompare(b));
  for (const q of query) {
    const matches = entries.map(([id, chunks]) => {
      let best = -Infinity;
      for (const v of chunks) {
        if (!q.length || q.length !== v.length) throw Error('incompatible local vectors');
        let dot = 0;
        for (let i = 0; i < q.length; i++) dot += q[i] * v[i];
        if (!Number.isFinite(dot)) throw Error('invalid local score');
        best = Math.max(best, dot);
      }
      return { id, best };
    });
    if (matches.length < 2 || matches.every((x) => x.best === matches[0].best)) continue;
    const mean = matches.reduce((n, t) => n + t.best, 0) / matches.length;
    const sigma = Math.sqrt(matches.reduce((sum, t) => sum + (t.best - mean) ** 2, 0) / matches.length);
    if (!sigma) continue;
    for (const { id, best } of matches)
      scores.set(id, Math.max(scores.get(id) ?? 0, (best - Math.max(0, mean)) / sigma));
  }
  return ranked(scores);
}

const methods = ['whole', 'recent', 'windows', 'stage'] as const;
type Method = (typeof methods)[number];
const counts = () => ({
  same: 0,
  different: 0,
  unlabeled: 0,
  skip: 0,
  direct: 0,
  topDirect: 0,
  topSame: 0,
  hit: 0,
  conflict: 0,
  unknown: 0,
  abstain: 0,
});
type RecordView = { raw: number[][]; stage?: number[][]; at?: string };
const empty: RecordView = { raw: [] };

export async function openRecall(
  input: LanguageInput,
  base: Record<'first' | 'back', Proposal[]>,
  encode: LocalEncoder,
  triggered: ReadonlySet<string>,
  observed: Pick<EvolutionInput, 'nodes' | 'edges'>,
) {
  const blind = { ...input, refs: [], catalog: [], deny: new Set<string>() };
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const vectors = new Map<string, number[][]>();
  const earlyViews = new Map<string, RecordView>(),
    lateViews = new Map<string, RecordView>();
  const search = await businessMemory(
    blind,
    async (texts) => {
      const result = await encode(texts);
      texts.forEach((t, i) => vectors.set(t, result[i]));
      return result;
    },
    triggered,
    (id, first, raw, stage) =>
      (first ? earlyViews : lateViews).set(id, { raw, stage: stage?.chunks, at: stage?.at }),
  );
  function retrieve(first: boolean) {
    const records = first ? earlyViews : lateViews;
    return search(first, false, true).map(({ meeting, links }) => {
      const target = records.get(meeting) ?? empty;
      const seen = docs.get(meeting)!.when;
      const raw = new Map<string, number[][]>(),
        stage = new Map<string, number[][]>(),
        days = new Map<string, number>();
      for (const id of links.pool) {
        const source = records.get(id)!;
        raw.set(id, source.raw);
        const available = source.stage?.length && (!first || (source.at && source.at < seen));
        stage.set(id, available ? source.stage! : source.raw);
        const gap = Math.abs(Date.parse(docs.get(id)!.day) - Date.parse(docs.get(meeting)!.day));
        days.set(id, 1 / (1 + gap));
      }
      const whole = { best: links.nearest, top: links.shortlist };
      const picks: Record<Method, PickSet> = {
        whole,
        recent: ranked(days),
        windows: windowPicks(target.raw, raw),
        stage: windowPicks(target.stage?.length ? target.stage : target.raw, stage),
      };
      return { meeting, picks, pool: links.pool, hasStage: !!target.stage?.length };
    });
  }
  // Freeze both retrievals before opening any active scope, feedback or follow-up relation.
  const initial = retrieve(true),
    revised = retrieve(false);
  const validated = await businessMemory(
    input,
    async (texts) =>
      texts.map((t) => {
        const v = vectors.get(t);
        if (!v) throw Error('missing local evidence');
        return v;
      }),
    triggered,
  );
  const assignments = (first: boolean) =>
    new Map(
      validated(first, true, true, 'both').map((r) => [
        r.meeting,
        { project: r.project.assignments!, client: r.client.assignments! },
      ]),
    );
  const early = assignments(true),
    late = assignments(false);
  const links = new Map<string, Set<string>>();
  for (const e of directHistory(
    { ...observed, workspace: input.workspace, docs: input.docs, runs: input.finished },
    [],
  ).back) {
    if (!links.has(e.meeting)) links.set(e.meeting, new Set());
    links.get(e.meeting)!.add(e.prior);
  }
  const grade = { ...input, roots: new Set<string>() };
  const start = freezeStack(grade, [{ name: 'base', rows: base.first }], true);
  const end = freezeStack(grade, [{ name: 'base', rows: base.back }], false);
  const mentions = transcriptMentions(input);
  const labels = new Map<string, Set<string>>();
  for (const r of start.refs) {
    if (r.kind !== 'project' || !docs.has(r.meetingId)) continue;
    if (!labels.has(r.meetingId)) labels.set(r.meetingId, new Set());
    labels.get(r.meetingId)!.add(r.scopeId);
  }
  const single = (id: string) => (labels.get(id)?.size === 1 ? [...labels.get(id)!][0] : undefined);
  const pre = new Set<string>();
  for (const [id, d] of docs) {
    const truth = single(id),
      scope = truth ? start.active.get(truth) : undefined;
    if (
      !start.kept.has(id) &&
      scope &&
      input.finished.has(id) &&
      !mentions(id, scope) &&
      (!scope.createdAt || scope.createdAt >= d.when)
    )
      pre.add(id);
  }
  function evaluate(rows: typeof initial, first: boolean) {
    const frame = first ? start : end;
    const allowed = first ? early : late;
    function summarize(items: typeof initial) {
      const report = {
        total: items.length,
        available: 0,
        withStage: 0,
        linked: 0,
        reachable: 0,
        ceiling: {
          within16: 0,
          project: 0,
          client: 0,
          either: 0,
          projectMatch: 0,
          projectUnknown: 0,
          projectConflict: 0,
          clientMatch: 0,
          clientUnknown: 0,
          clientConflict: 0,
          anyMatch: 0,
        },
        whole: counts(),
        recent: counts(),
        windows: counts(),
        stage: counts(),
      };
      for (const { meeting, picks, pool, hasStage } of items) {
        const target = single(meeting);
        const related = links.get(meeting);
        if (pool.length) report.available++;
        if (hasStage) report.withStage++;
        if (related?.size) report.linked++;
        const direct = pool.filter((id) => related?.has(id));
        if (direct.length) {
          report.reachable++;
          // Retrospective upper bound only. A correct answer wins over other
          // alternatives here, which a deployed retriever could not know.
          const c = report.ceiling;
          if (pool.indexOf(direct[0]) < 16) c.within16++;
          const assignments = allowed.get(meeting)!;
          const projects = direct.map((id) => assignments.project.get(id)).filter(Boolean);
          const clients = direct.map((id) => assignments.client.get(id)).filter(Boolean);
          const firms = new Set(
            start.refs.filter((r) => r.meetingId === meeting && r.kind === 'client').map((r) => r.scopeId),
          );
          const hit = !!target && projects.includes(target),
            firm = clients.some((id) => id && firms.has(id));
          if (projects.length) {
            c.project++;
            c[hit ? 'projectMatch' : !target ? 'projectUnknown' : 'projectConflict']++;
          }
          if (clients.length) {
            c.client++;
            c[firm ? 'clientMatch' : !firms.size ? 'clientUnknown' : 'clientConflict']++;
          }
          if (projects.length || clients.length) c.either++;
          if (hit || firm) c.anyMatch++;
        }
        for (const method of methods) {
          const score = report[method],
            { best, top } = picks[method];
          if (top.some((id) => related?.has(id))) score.topDirect++;
          if (target && top.some((id) => single(id) === target)) score.topSame++;
          if (best && related?.has(best)) score.direct++;
          const other = best ? single(best) : undefined;
          score[!best ? 'skip' : !target || !other ? 'unlabeled' : target === other ? 'same' : 'different']++;
          const project = best ? allowed.get(meeting)?.project.get(best) : undefined;
          score[!project ? 'abstain' : !target ? 'unknown' : target === project ? 'hit' : 'conflict']++;
        }
      }
      return report;
    }
    return {
      all: summarize(rows),
      blank: summarize(rows.filter((r) => !frame.kept.has(r.meeting))),
      beforeCatalog: summarize(rows.filter((r) => pre.has(r.meeting))),
    };
  }
  return {
    total: docs.size,
    first: evaluate(initial, true),
    wait: evaluate(initial, false),
    back: evaluate(revised, false),
    baseline: { first: start.score(start.kept), back: end.score(end.kept) },
  };
}

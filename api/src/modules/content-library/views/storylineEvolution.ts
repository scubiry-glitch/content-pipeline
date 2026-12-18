// 三种脉络视图共享的只读投影。原证据、同一时间组和关系方向不改写，展示优先级不参与归属。
import type { BusinessEdge } from '../../meeting-notes/index.js';
import type { LLMAdapter } from '../types.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { storylineBoundaries } from './storylineBoundaries.js';
import { complete, withdrawn } from '../storylines/changes.js';
import { sourceKey } from '../storylines/aggregation.js';
import { readContentModelJobOutput } from '../model/jobs.js';
import type { KnowledgeLine, KnowledgeProjection, SourceKind } from './projection.js';
import { parseStageNarratives, prepareStorylineStages } from './storylineStages.js';
import { visibleStorylineEvidence } from './storylineEvidence.js';

export type EvolutionOptions = { source?: SourceKind; provider?: LLMAdapter };
export type EvolutionEvent = {
  key: string;
  title: string;
  at: string | null;
  kind: string;
  signalType?: string | null;
  pinned?: boolean;
  agenda?: string;
  family?: string;
  state?: string | null;
};
type Step = { at: string; eventIds: string[] };
type Caption = { name: string; summary: string };
const turning = new Set([
  'supersedes',
  'cancels',
  'completes',
  'falsifies',
  'resolves',
  'contested_by',
  'blocks',
  'rejected_at',
]);
const base: Record<string, number> = {
  decision: 7,
  commitment: 5,
  tension: 6,
  meeting_question: 3,
  assumption: 2,
  judgment: 2,
};

export function buildEvolution(
  events: EvolutionEvent[],
  steps: Step[],
  evidence: BusinessEdge[],
  captions?: Map<number, Caption>,
) {
  const byKey = new Map(events.map((e) => [e.key, e]));
  const score = new Map(events.map((e) => [e.key, (base[e.signalType ?? e.kind] ?? 1) + (e.pinned ? 6 : 0)]));
  const seen = new Set<string>();
  const links = evidence
    .flatMap((e) => {
      if (
        e.status !== 'active' ||
        !e.meetingId ||
        !e.turn ||
        !Number.isSafeInteger(e.turn) ||
        e.turn < 1 ||
        !byKey.has(e.to) ||
        (e.from && !byKey.has(e.from)) ||
        e.from === e.to
      )
        return [];
      const id = JSON.stringify([e.from, e.to, e.rel, e.meetingId, e.turn]);
      if (seen.has(id)) return [];
      seen.add(id);
      const { from, to, rel, at, meetingId, turn, cross } = e;
      const reverse = cross || ['implements', 'resolves', 'abstracted_from'].includes(rel);
      return [
        {
          from,
          to,
          rel,
          at,
          meetingId,
          turn,
          cross,
          origin: reverse || !from ? to : from,
          destination: reverse || !from ? from : to,
        },
      ];
    })
    .sort((a, b) => a.at.localeCompare(b.at) || a.to.localeCompare(b.to) || a.rel.localeCompare(b.rel));
  const peers = new Map<string, Set<string>>();
  const incoming = new Set(links.map((e) => e.destination));
  const outgoing = new Set(links.map((e) => e.origin));
  const turns = new Set<string>();
  const impacted = new Set<string>();
  for (const e of links) {
    if (e.from && turning.has(e.rel)) turns.add(e.from);
    for (const id of [e.from, e.to]) {
      if (!id) continue;
      if (!peers.has(id)) peers.set(id, new Set());
      peers.get(id)!.add(id === e.from ? e.to : (e.from ?? e.meetingId));
      if (e.cross || e.rel === 'implements') impacted.add(id);
    }
  }
  for (const [id, value] of score) {
    score.set(
      id,
      value +
        (incoming.has(id) && outgoing.has(id) ? 32 : 0) +
        (turns.has(id) ? 14 : 0) +
        (impacted.has(id) ? 6 : 0) +
        Math.min(8, (peers.get(id)?.size ?? 0) * 2),
    );
  }
  // 只沿有原文依据的跨会关系寻找业务主链，长串重申不挤掉一次明确的决策替代。
  const paths = new Map<string, { value: number; prior?: string }>();
  let end: string | undefined;
  for (const e of links) {
    if (!e.from || !e.cross || e.rel === 'same_as' || e.rel === 'reaffirms') continue;
    const before = Date.parse(byKey.get(e.to)?.at ?? '');
    const after = Date.parse(byKey.get(e.from)?.at ?? '');
    if (!(before < after)) continue;
    const value = (paths.get(e.to)?.value ?? score.get(e.to)!) + score.get(e.from)!;
    if ((paths.get(e.from)?.value ?? 0) >= value) continue;
    paths.set(e.from, { value, prior: e.to });
    if (!end || value > paths.get(end)!.value) end = e.from;
  }
  const spine: string[] = [];
  while (end) {
    spine.unshift(end);
    end = paths.get(end)?.prior;
  }
  const assigned = new Set<string>();
  const groups = steps
    .map((step, index) => {
      const ids = step.eventIds.filter((id) => {
        if (assigned.has(id) || !byKey.has(id)) return false;
        assigned.add(id);
        return true;
      });
      return { ids, at: step.at, index };
    })
    .filter((g) => g.ids.length);
  const cuts = storylineBoundaries(groups, byKey, links);
  const priority = (a: string, b: string) =>
    Number(peers.has(b)) - Number(peers.has(a)) || score.get(b)! - score.get(a)!;
  const order = (a: string, b: string) => priority(a, b) || a.localeCompare(b);
  function phase(ids: string[], subset: typeof groups, boundary?: (typeof cuts)[number]) {
    const ranked = [...ids].sort(order);
    const lead = ranked[0];
    const milestone = subset.find((g) => g.ids.includes(lead));
    const caption = subset.length === 1 && milestone ? captions?.get(milestone.index + 1) : undefined;
    const selected = new Set(
      [...new Set([lead, ...spine.filter((id) => ids.includes(id)), ...ranked])].slice(0, 9),
    );
    const rows = ids.map((id) => byKey.get(id)!);
    const tracked = rows.filter((e) => e.signalType === 'commitment' && e.state && !withdrawn({ state: e.state }));
    return {
      id: boundary ? 'phase:' + ids[0] : 'undated',
      basis: boundary?.basis ?? [],
      reason: boundary?.reason ?? '日期待补',
      start: subset[0]?.at ?? null,
      end:
        rows
          .map((e) => e.at)
          .filter((at): at is string => !!at)
          .sort()
          .at(-1) ?? null,
      ids,
      lead,
      highlights: ids.filter((id) => selected.has(id)),
      name: !subset.length
        ? '日期待补'
        : caption?.name ||
          (boundary && byKey.get(boundary.anchor)?.agenda) ||
          (boundary?.basis.includes(boundary.anchor) && byKey.get(boundary.anchor)?.title) ||
          byKey.get(lead)?.agenda ||
          byKey.get(lead)?.title ||
          '未命名事件',
      summary: caption?.summary,
      model: !!caption,
      decisions: rows.filter((e) => e.signalType === 'decision').length,
      commitments: rows.filter((e) => e.signalType === 'commitment').length,
      tracked: tracked.length,
      fulfilled: tracked.filter((e) => complete({ state: e.state ?? undefined })).length,
      risks: rows.filter((e) => e.signalType === 'tension' || e.state === 'at_risk' || e.state === 'slipped')
        .length,
      turns: ids.filter((id) => turns.has(id)),
    };
  }
  const phases = cuts.map((boundary, i) => {
    const subset = groups.slice(boundary.at, cuts[i + 1]?.at);
    return phase(
      subset.flatMap((g) => g.ids),
      subset,
      boundary,
    );
  });
  const undated = events.filter((e) => !assigned.has(e.key)).map((e) => e.key);
  if (undated.length) phases.push(phase(undated, []));
  const dated = phases
    .filter((p) => p.start)
    .map((p) => p.lead)
    .reverse();
  const focus = dated.sort(priority)[0] ?? phases[0]?.lead;
  return { phases, links, spine, focus };
}

export async function readEvolution(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  line: KnowledgeLine,
  members: EvolutionEvent[],
  steps: Step[],
  options: EvolutionOptions,
) {
  const nodes = line.members.map((m) => p.nodeByKey.get(sourceKey(m))!);
  const { points, edges, families } = await visibleStorylineEvidence(db, ws, scope, p, nodes);
  const key = (f: { kind: string; id: string }) =>
    sourceKey({
      kind: f.kind === 'question' ? 'meeting_question' : 'meeting_signal',
      id: f.id,
    });
  const facts = new Map(points.map((f) => [key(f), f]));
  const keys = new Map(points.map((f) => [f.kind + ':' + f.id, key(f)]));
  const links = edges.flatMap((e) => {
    const from = e.from && keys.get(e.from),
      to = keys.get(e.to);
    if (!to || (e.from && !from) || !families.has(e.meetingId)) return [];
    const target = families.get(facts.get(to)!.meetingId);
    if (!target || (e.cross && families.get(e.meetingId) === target)) return [];
    return [{ ...e, from, to }];
  });
  // 只接受当前成员、来源、范围和时间切分完全匹配的模型缓存。读取不会生成任务。
  const prepared = await prepareStorylineStages(db, ws, scope, options.source, p, line);
  const cached = steps.length ? await readContentModelJobOutput(db, prepared.input, options.provider) : undefined;
  let captions;
  if (cached) {
    try {
      captions = parseStageNarratives(cached, steps.length);
    } catch {
      /* 旧格式缓存不可用时保留原始事件标题 */
    }
  }
  return buildEvolution(
    members.map((m) => ({
      ...m,
      agenda: facts.get(m.key)?.agenda,
      family: families.get(facts.get(m.key)?.meetingId ?? ''),
      state: facts.get(m.key)?.state,
    })),
    steps,
    links,
    captions,
  );
}

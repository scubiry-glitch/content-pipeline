import { classifyDomain, inferLineCausality } from '../storylines/causality.js';
import { sourceKey } from '../storylines/aggregation.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { routerLlm } from '../model/provider.js';
import { prepareSubjectCausality, subjectCausality } from '../storylines/subjectCausality.js';
import type { KnowledgeProjection } from './projection.js';

export function timeline(p: KnowledgeProjection) {
  const events = p.nodes.map((n) => ({
    key: sourceKey(n),
    kind: n.kind,
    id: n.id,
    title: n.title,
    at: n.at,
    lineKeys: n.lineKeys,
  }));
  const dated = events
    .filter((e) => Number.isFinite(Date.parse(e.at ?? '')))
    .sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!) || a.key.localeCompare(b.key));
  const lanes = p.lines.map((l) => ({ key: l.key, label: l.label }));
  const edges = p.lines.flatMap((l) =>
    inferLineCausality(
      l.members.map((m) => ({
        id: sourceKey(m),
        sourceId: m.id,
        role: m.kind === 'meeting_question' ? 'question' : 'evidence',
        at: p.nodeByKey.get(sourceKey(m))!.at,
      })),
    ).edges.map((e) => ({ ...e, lineKey: l.key })),
  );
  return {
    data: {
      lanes,
      events: dated,
      undated: events.filter((e) => !Number.isFinite(Date.parse(e.at ?? ''))),
      edges,
    },
    meta: p.meta(p.nodes),
  };
}

interface AxisEdge {
  from: string;
  to: string;
  type: string;
  mechanism: string;
  basis: 'temporal' | 'cached';
}
async function cachedEdges(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
): Promise<AxisEdge[]> {
  const storedIds = new Map(p.origins.filter((o) => o.id).map((o) => [o.key, o.id!]));
  if (
    storedIds.size < 3 ||
    !(await db.query("SELECT to_regclass('content_model_job_cache') AS name")).rows[0].name
  )
    return [];
  const edges: AxisEdge[] = [];
  for (const subject of p.subjects) {
    const shown = new Map(
      p.lines
        .filter((l) => l.subjectIds.includes(subject.id) && storedIds.has(l.key))
        .map((l) => [storedIds.get(l.key)!, l]),
    );
    if (shown.size < 3) continue;
    const prepared = await prepareSubjectCausality(db, ws, subject.id, scope);
    if (!prepared || prepared.base.lines.length < 3) continue;
    // Cached mechanisms can refer to any line in the prompt. Require its entire evidence set to be visible.
    const current = prepared.base.lines.every((raw) => {
      const line = shown.get(raw.id),
        refs = prepared.evidenceByLine.get(raw.id) ?? [];
      if (!line || line.label !== raw.label || !refs.length) return false;
      const members = new Map(line.members.map((m) => [sourceKey(m), m]));
      return (
        members.size === new Set(refs.map((r) => sourceKey({ id: r.sourceId, kind: r.kind }))).size &&
        refs.every((r) => members.get(sourceKey({ id: r.sourceId, kind: r.kind }))?.memberIds.includes(r.id))
      );
    });
    if (!current) continue;
    const result = await subjectCausality(prepared, routerLlm, db);
    edges.push(
      ...result.causal.map((e) => ({
        ...e,
        from: shown.get(e.from)!.key,
        to: shown.get(e.to)!.key,
        basis: 'cached' as const,
      })),
    );
  }
  return edges;
}

export async function timelineAxis(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
) {
  const base = timeline(p);
  const subjects = new Map(p.subjects.map((s) => [s.id, s]));
  const groups = new Map(p.groups.map((g) => [g.id, { id: g.id, name: g.name }]));
  const lanes = p.lines.map((l) => ({
    key: l.key,
    label: l.label,
    tier: l.signal.tier,
    subjects: l.subjectIds.flatMap((id) => subjects.get(id) ?? []),
    concepts: l.groupIds.flatMap((id) => groups.get(id) ?? []),
  }));
  const spans = p.lines.map((l) => {
    const dates = l.members
      .flatMap((m) => p.nodeByKey.get(sourceKey(m))?.at ?? [])
      .map(Date.parse)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    return {
      id: l.key,
      label: l.label,
      subjects: l.subjectIds,
      span: dates.length
        ? { start: new Date(dates[0]).toISOString(), end: new Date(dates[dates.length - 1]).toISOString() }
        : null,
    };
  });
  const edges: AxisEdge[] = [];
  for (const s of subjects.keys()) {
    const domain = classifyDomain(spans.filter((l) => l.subjects.includes(s)));
    edges.push(
      ...domain.handoffs.map((h) => ({
        from: h.from,
        to: h.to,
        type: '时序交接候选',
        mechanism: '间隔 ' + h.gapDays + ' 天',
        basis: 'temporal' as const,
      })),
    );
  }
  edges.push(...(await cachedEdges(db, ws, scope, p)));
  const lineEdges = [...new Map(edges.map((e) => [JSON.stringify(e), e])).values()];
  return { data: { ...base.data, lanes, lineEdges }, meta: base.meta };
}

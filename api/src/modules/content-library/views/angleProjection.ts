import type { PlanSource, Subscription } from '../storylines/indexPlan.js';
import type { KnowledgeLine, KnowledgeNode, KnowledgeProjection } from './projection.js';
import { sourceKey } from '../storylines/aggregation.js';
import { lineId } from '../storylines/identity.js';
import { contentFitness, lineSignal } from '../storylines/diagnostics.js';
import { readDecisions } from '../storylines/editorial.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import type { Angle } from '../storylines/angles.js';
import { lastingAngles } from '../storylines/lastingAngles.js';
import { refine } from '../storylines/angleFeedback.js';
import { trackEvidence } from './storylinePerspectives.js';

export const virtualKey = (id: string) => 'angle:' + id;
export const factKey = (n: KnowledgeNode) =>
  (n.kind === 'meeting_question' ? 'question' : n.signalType) + ':' + n.id;

// Match by typed source, original owner and citation, never by whole meeting or whole story.
export function angleMembers(p: KnowledgeProjection, a: Angle) {
  const byFact = new Map(a.matches.map((m) => [m.from, m]));
  return p.nodes.flatMap((n) => {
    const m = byFact.get(factKey(n));
    if (!m?.citation || !n.lineKeys.includes(m.key) || n.meetingId !== m.citation.meetingId) return [];
    return [{ kind: n.kind, id: n.id, origins: [] as string[], memberIds: [] as string[] }];
  });
}
function compose(
  ws: string,
  p: KnowledgeProjection,
  key: string,
  title: string,
  members: KnowledgeLine['members'],
  existing?: KnowledgeLine,
): KnowledgeLine {
  const unique = new Map((existing?.members ?? []).map((m) => [sourceKey(m), m]));
  for (const m of members) if (!unique.has(sourceKey(m))) unique.set(sourceKey(m), m);
  const nodes = [...unique.keys()].map((k) => p.nodeByKey.get(k)!);
  const ids = new Set(nodes.flatMap((n) => n.subjects));
  const signal = lineSignal(
    nodes.map((n) => ({
      kind: n.kind === 'meeting_signal' ? 'meeting_signal' : n.kind,
      signalType: n.signalType!,
      scopeIds: n.scopeIds ?? [],
      id: n.id,
      title: n.title,
      at: n.at,
      subjects: n.subjects,
      signalTier: n.signalTier ?? undefined,
    })),
  );
  const base: KnowledgeLine = existing ?? {
    lineId: lineId(ws, key),
    key,
    label: title,
    subjectIds: p.subjects.filter((s) => ids.has(s.id)).map((s) => s.id),
    topicId: null,
    fixed: false,
    facet: null,
    groupIds: [],
    status: 'active',
    flags: ['active'],
    dirtyReasons: [],
    splitPeers: [],
    okrMatches: [],
    signal,
    content: contentFitness(title, signal),
    memberCount: 0,
    members: [],
  };
  return {
    ...base,
    signal,
    content: contentFitness(base.label, signal),
    members: [...unique.values()],
    memberCount: unique.size,
  };
}

export function virtualProjection(ws: string, p: KnowledgeProjection, a: Angle): KnowledgeProjection {
  return projectMembers(ws, p, a.id, a.title, angleMembers(p, a), a.question);
}
export function projectMembers(
  ws: string,
  p: KnowledgeProjection,
  id: string,
  title: string,
  members: KnowledgeLine['members'],
  question?: string,
) {
  const line = compose(ws, p, virtualKey(id), title, members);
  const keys = new Set(line.members.map(sourceKey));
  const nodes = p.nodes.filter((n) => keys.has(sourceKey(n))).map((n) => ({ ...n, lineKeys: [line.key] }));
  const routeGoals = new Map<string, string>();
  if (question) routeGoals.set(line.key, question);
  return { ...p, routeGoals, lines: [line], nodes, nodeByKey: new Map(nodes.map((n) => [sourceKey(n), n])) };
}

export async function bindings(db: StorylineQueryClient, ws: string, scope: string | null) {
  const installed = (await db.query("SELECT to_regclass('content_storyline_angle_index') AS angle_index"))
    .rows[0]?.angle_index;
  if (!installed) return;
  return (
    await db.query(
      `SELECT angle_id AS id,target_key AS key,create_line AS create,definition
    FROM content_storyline_angle_index WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid
    ORDER BY create_line DESC,target_key,angle_id`,
      [ws, scope],
    )
  ).rows as { id: string; key: string; create: boolean; definition: Subscription }[];
}
export async function withIndexedAngles(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  installed?: Awaited<ReturnType<typeof bindings>>,
  cached?: Map<string, Angle>,
) {
  const links = installed ?? (await bindings(db, ws, scope));
  if (!links?.length) return p;
  const requested = new Set(
    links.flatMap((r) => (r.definition.sources ? sourceAngles(r.definition.sources) : [r.id])),
  );
  const angles =
    cached ??
    (requested.size
      ? new Map(
          lastingAngles(ws, scope, (await trackEvidence(db, ws, scope, p)).tracks, requested).map((a) => [
            a.id,
            a,
          ]),
        )
      : new Map<string, Angle>());
  const roots = new Map(links.filter((l) => l.create).map((l) => [l.key, l.definition]));
  const lines = new Map(p.lines.map((l) => [l.key, l]));
  const routeGoals = new Map(p.routeGoals);
  const routeGroups = new Map(p.routeGroups);
  const decisions = await readDecisions(db, ws, scope);
  const extras = new Map<string, Set<string>>();
  for (const entry of links) {
    const raw = angles.get(entry.id);
    const existing = lines.get(entry.key);
    const root = roots.get(entry.key);
    if ((!existing && !root) || existing?.status === 'archived') continue;
    const a = entry.definition;
    const incoming = a.sources ? gather(p, angles, a.sources) : raw ? angleMembers(p, refine(raw, a)) : [];
    const excluded = new Set(decisions.filter((d) => d.key === entry.key && !d.included).map(sourceKey));
    const members = incoming.filter((m) => !excluded.has(sourceKey(m)));
    if (!members.length) continue;
    const line = compose(ws, p, entry.key, root?.title ?? a.title, members, existing);
    if (root?.question) routeGoals.set(entry.key, root.question);
    if (root?.group) routeGroups.set(entry.key, root.group);
    lines.set(entry.key, line);
    for (const m of members) {
      const k = sourceKey(m),
        set = extras.get(k) ?? new Set<string>();
      set.add(entry.key);
      extras.set(k, set);
    }
  }
  const nodes = p.nodes.map((n) => ({
    ...n,
    lineKeys: [...new Set([...n.lineKeys, ...(extras.get(sourceKey(n)) ?? [])])],
  }));
  return {
    ...p,
    routeGroups,
    routeGoals,
    lines: [...lines.values()],
    nodes,
    nodeByKey: new Map(nodes.map((n) => [sourceKey(n), n])),
  };
}

export function gather(p: KnowledgeProjection, angles: Map<string, Angle>, sources: PlanSource[]) {
  const members = new Map<string, KnowledgeLine['members'][number]>();
  for (const src of sources) {
    const a = angles.get(src.key);
    const raw =
      src.kind === 'line'
        ? p.lines.find((l) => l.key === src.key && l.status !== 'archived')?.members
        : a
          ? angleMembers(p, { ...a, matches: a.matches.filter((m) => !src.excluded?.includes(m.from!)) })
          : undefined;
    for (const m of raw ?? []) {
      const k = sourceKey(m),
        n = p.nodeByKey.get(k);
      if (
        !n ||
        src.blocked?.includes(k) ||
        src.filters?.some((group) => !group.some((t) => n.title.includes(t)))
      )
        continue;
      members.set(k, { kind: m.kind, id: m.id, origins: [], memberIds: [] });
    }
  }
  return [...members.values()];
}
export function sourceAngles(sources: PlanSource[]) {
  return sources.flatMap((s) => (s.kind === 'angle' ? [s.key] : []));
}

import { mergedLineKeys } from './identity.js';
import { diagnoseStartup } from './bootstrap.js';
import { readDecisions, type MemberDecision } from './editorial.js';
import { sourceKey } from './aggregation.js';
import { prepareAggregation } from './aggregationRepository.js';
import { diagnoseGrowth, type DiagnosticLine, type DiagnosticRoute } from './diagnostics.js';
import type { StorylineQueryClient } from './repository.js';
import { loadRoutingInputs } from './routingInputs.js';
import { planSubjectRoutes, routeKey, type RoutingCandidate, type MatchObserver } from './ruleRouting.js';

export type Inspection = {
  omitRule?: string;
  reprioritize?: { id: string; priority: number };
  observe?: MatchObserver;
  reasons?: Map<string, string>;
};

async function includeMissingLines(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  view: Awaited<ReturnType<typeof prepareAggregation>>['view'],
  candidates: RoutingCandidate[],
  decisions: MemberDecision[],
) {
  const visible = new Set(candidates.map(sourceKey));
  const projected = new Set(view.lines.map((l) => l.key));
  const missing = new Set(
    decisions.filter((e) => visible.has(sourceKey(e)) && !projected.has(e.key)).map((e) => e.key),
  );
  // 筛选后可能只剩手工排除项。仅当相同权限下的完整投影仍有这条线时保留空详情和已确认目标。
  if (!missing.size) return;
  const all = await loadRoutingInputs(db, ws, scope);
  const routes = planSubjectRoutes(all.rules, all.candidates).changed.flatMap((s) => s.lines);
  const full = (await prepareAggregation(db, ws, scope, all, routes, decisions)).view;
  const extra = full.lines
    .filter((l) => missing.has(l.key))
    .map((l) => ({ ...l, members: l.members.filter((m) => visible.has(sourceKey(m))) }));
  const keys = new Set(extra.map((l) => l.key));
  const members = new Set(extra.flatMap((l) => l.members.map(sourceKey)));
  const origins = new Set(extra.flatMap((l) => l.members.flatMap((m) => m.origins)));
  const existingOrigins = new Set(view.origins.map((o) => o.key));
  view.lines.push(...extra);
  view.origins.push(...full.origins.filter((o) => origins.has(o.key) && !existingOrigins.has(o.key)));
  view.review = view.review.filter((r) => !members.has(sourceKey(r)) || r.origins.length > 0);
  for (const g of full.groups) {
    const additional = g.lines.filter((k) => keys.has(k));
    if (!additional.length) continue;
    const group = view.groups.find((x) => x.id === g.id);
    if (group) group.lines.push(...additional);
    else view.groups.push({ ...g, lines: additional });
  }
}

/** Diagnosis reads the exact evidence projection shown by A2.3, including manual edits and split views. */
export async function readDiagnosedAggregation(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  now = new Date(),
  sources?: readonly RoutingCandidate['kind'][],
  inspection?:Inspection,
) {
  const decisions = await readDecisions(db, ws, scope);
  const inputs = await loadRoutingInputs(db, ws, scope, sources, undefined, { omitRule: inspection?.omitRule });
  const preview = inspection?.reprioritize;
  if (preview) inputs.rules = inputs.rules.map(r => r.id === preview.id ? { ...r, priority: preview.priority } : r);
  const matched = planSubjectRoutes(inputs.rules, inputs.candidates, undefined, inspection?.observe).changed.flatMap(
    (subject) => subject.lines,
  );
  const { catalog, view, stored } = await prepareAggregation(db, ws, scope, inputs, matched, decisions, inspection?.reasons);
  if (sources && decisions.length) await includeMissingLines(db, ws, scope, view, inputs.candidates, decisions);
  const usage = await db.query(
    `SELECT kr->>'id' AS kr_id, route_id FROM content_dashboard_config c
    CROSS JOIN LATERAL jsonb_array_elements(c.data->'krs') kr
    CROSS JOIN LATERAL jsonb_array_elements_text(kr->'routeIds') route_id
    WHERE c.workspace_id=$1 AND c.kind='okr' AND kr->>'id' IS NOT NULL ORDER BY route_id,kr_id`,
    [ws],
  );
  const byRoute = new Map<string, string[]>();
  for (const { route_id, kr_id } of usage.rows) {
    const ids = byRoute.get(route_id) ?? [];
    ids.push(kr_id);
    byRoute.set(route_id, ids);
  }
  const concepts = new Map(catalog.issues.map((i) => [i.id, i.groups.map((g) => g.id)]));
  const routes: DiagnosticRoute[] = inputs.rules
    .filter((r) => !r.reserved)
    .map((r) => ({
      ...r,
      groupIds: concepts.get(r.topicId) ?? [],
      goal: r.goal ?? '',
      krIds: byRoute.get(r.id) ?? [],
    }));
  const anchors = new Map(routes.map((r) => [routeKey(r.id), r.id]));
  const evidence = new Map(inputs.candidates.map((n) => [sourceKey(n), n]));
  const lines: DiagnosticLine[] = view.lines.map((line) => {
    const origin = stored.get(line.key);
    const visibleMembers = new Set(line.members.map(sourceKey));
    const recordedRoutes = [
      ...new Set(origin?.members.flatMap(member => member.route && visibleMembers.has(sourceKey(member)) ? [member.route] : [])),
    ];
    const routeId = anchors.get(line.key) ?? (recordedRoutes.length === 1 ? recordedRoutes[0] : undefined);
    return {
      ...line,
      groupIds: concepts.get(line.topicId ?? '') ?? [],
      archived: origin?.archived === true,
      routeId,
      members: line.members.map((member) => evidence.get(sourceKey(member))!),
    };
  });
  const byLine = new Map(lines.map(line => [line.key,line.routeId]));
  const excluded = new Set(decisions.filter(e => !e.included).map(sourceKey));
  return { inputs, view, catalog, excluded, aliases: mergedLineKeys([...stored.values()]), diagnostics: diagnoseGrowth(lines, routes, now), byLine };
}

export async function readStorylineDiagnostics(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  now = new Date(),
  sources?: readonly RoutingCandidate['kind'][],
) {
  const { inputs, diagnostics, view, catalog } = await readDiagnosedAggregation(db, ws, scope, now, sources);
  const startup = diagnoseStartup({
    candidates: inputs.candidates.length, signals: inputs.gate.signalTypes, rules: inputs.rules.length,
    subjects: catalog.subjects.length, issues: catalog.issues.length, review: view.review,
  });
  return { ...diagnostics, gate: inputs.gate, startup, profiles: inputs.profiles };
}

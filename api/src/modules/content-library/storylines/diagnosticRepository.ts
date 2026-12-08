import { sourceKey } from './aggregation.js';
import { prepareAggregation } from './aggregationRepository.js';
import { diagnoseGrowth, type DiagnosticLine, type DiagnosticRoute } from './diagnostics.js';
import type { StorylineQueryClient } from './repository.js';
import { loadRoutingInputs } from './routingInputs.js';
import { planSubjectRoutes, routeKey, type RoutingCandidate } from './ruleRouting.js';

/** Diagnosis reads the exact evidence projection shown by A2.3, including manual edits and split views. */
export async function readDiagnosedAggregation(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  now = new Date(),
  sources?: readonly RoutingCandidate['kind'][],
) {
  const inputs = await loadRoutingInputs(db, ws, scope, sources);
  const matched = planSubjectRoutes(inputs.rules, inputs.candidates).changed.flatMap((subject) => subject.lines);
  const { catalog, view, stored } = await prepareAggregation(db, ws, scope, inputs, matched);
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
    const recordedRoutes = [...new Set(origin?.members.flatMap((member) => (member.route ? [member.route] : [])))];
    const routeId = anchors.get(line.key) ?? (recordedRoutes.length === 1 ? recordedRoutes[0] : undefined);
    return {
      ...line,
      groupIds: concepts.get(line.topicId ?? '') ?? [],
      archived: origin?.archived === true,
      routeId,
      members: line.members.map((member) => evidence.get(sourceKey(member))!),
    };
  });
  return { inputs, view, catalog, diagnostics: diagnoseGrowth(lines, routes, now) };
}

export async function readStorylineDiagnostics(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  now = new Date(),
  sources?: readonly RoutingCandidate['kind'][],
) {
  const { inputs, diagnostics } = await readDiagnosedAggregation(db, ws, scope, now, sources);
  return { ...diagnostics, gate: inputs.gate };
}

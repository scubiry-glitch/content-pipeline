import type { StorylineQueryClient } from '../storylines/repository.js';
import { routeKey } from '../storylines/ruleRouting.js';
import type { KnowledgeProjection } from './projection.js';

interface KeyResult {
  id: string;
  title: string;
  target: string;
  routeIds: string[];
}
interface Objective {
  id: string;
  title: string;
  target: string;
  groupTitle: string;
  krs: KeyResult[];
}
export interface OkrRoute {
  id: string;
  label: string;
  topicId: string | null;
  subjectId: string | null;
  lineId?: string;
  supportLineIds: string[];
  reserved: boolean;
}
export interface CoverageLine {
  key: string;
  label: string;
  topicId: string | null;
  subjectIds: string[];
  memberCount: number;
  declaredRoute?: string;
}

export function buildOkrCoverage(objectives: Objective[], routes: OkrRoute[], lines: CoverageLine[]) {
  // 115 line IDs and local route keys refer to the same preferred line.
  const localKeys = new Map(routes.filter((r) => r.lineId).map((r) => [r.lineId!, routeKey(r.id)]));
  const anchors = new Map(
    routes.map((route) => {
      const preferredKey = routeKey(route.id);
      const ids = [route.lineId, ...route.supportLineIds].filter((id): id is string => !!id);
      const configured = new Set(ids.flatMap((id) => [id, localKeys.get(id) ?? id]));
      const state = route.reserved ? 'reserved' : route.topicId && route.subjectId ? 'active' : 'unresolved';
      const links = (
        state === 'active'
          ? lines.filter((line) => {
              if (configured.has(line.key) || line.key === preferredKey || line.declaredRoute === route.id)
                return true;
              // A native line can mount through its confirmed registry concept and subject.
              return (
                !line.declaredRoute &&
                !line.key.startsWith('route:') &&
                line.topicId === route.topicId &&
                line.subjectIds.includes(route.subjectId!)
              );
            })
          : []
      )
        .map((line) => ({
          key: line.key,
          label: line.label,
          memberCount: line.memberCount,
          preferred: !!route.lineId && (line.key === route.lineId || line.key === localKeys.get(route.lineId)),
        }))
        .sort(
          (a, b) =>
            Number(b.preferred) - Number(a.preferred) ||
            b.memberCount - a.memberCount ||
            a.key.localeCompare(b.key),
        );
      if (!route.lineId && links.length) links[0].preferred = true;
      return [
        route.id,
        { id: route.id, label: route.label, topicId: route.topicId, subjectId: route.subjectId, state, links },
      ] as const;
    }),
  );

  const summary = { total: 0, covered: 0, partial: 0, missing: 0 };
  const results = objectives.map(({ krs, ...objective }) => ({
    ...objective,
    krs: krs.map(({ routeIds, ...kr }) => {
      const items = [...new Set(routeIds)].map(
        (id) =>
          anchors.get(id) ?? { id, label: id, topicId: null, subjectId: null, state: 'unknown', links: [] },
      );
      const activeAnchors = items.filter((a) => a.state === 'active' || a.state === 'unresolved').length;
      const links = items.flatMap((a) => a.links);
      const strongLinks = links.filter((l) => l.memberCount >= 3).length;
      const status =
        links.length === 0
          ? 'missing'
          : links.length >= activeAnchors && strongLinks > 0
            ? 'covered'
            : 'partial';
      summary.total++;
      summary[status]++;
      return { ...kr, status, activeAnchors, linkCount: links.length, strongLinks, anchors: items };
    }),
  }));
  return { summary, objectives: results };
}

export async function okrCoverage(db: StorylineQueryClient, ws: string, p: KnowledgeProjection) {
  const config = await db.query(
    `SELECT kind, external_id, data FROM content_dashboard_config
    WHERE workspace_id=$1 AND kind IN ('okr','route') ORDER BY kind,external_id`,
    [ws],
  );
  const resolved = new Map(p.okrRouting.rules.map((r) => [r.id, r]));
  const routes: OkrRoute[] = config.rows
    .filter((r) => r.kind === 'route')
    .map(({ external_id: id, data }) => {
      const rule = resolved.get(id);
      return {
        id,
        label: rule?.label ?? data.canonicalConcept ?? id,
        topicId: rule?.topicId ?? null,
        subjectId: rule?.subjectId ?? null,
        lineId: data.lineId,
        supportLineIds: data.supportLineIds ?? [],
        reserved: data.isReserved === true,
      };
    });
  const objectives = config.rows.filter((r) => r.kind === 'okr').map(({ data }) => data as Objective);
  const data = buildOkrCoverage(
    objectives,
    routes,
    p.lines.map((line) => ({ ...line, declaredRoute: p.okrRouting.byLine.get(line.key) })),
  );
  const keys = new Set(
    data.objectives.flatMap((o) => o.krs.flatMap((kr) => kr.anchors.flatMap((a) => a.links.map((l) => l.key)))),
  );
  return { data, meta: p.meta(p.lines.filter((l) => keys.has(l.key)).flatMap((l) => l.members)) };
}

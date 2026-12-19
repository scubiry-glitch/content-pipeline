import { lineId } from '../storylines/identity.js';
import { readGraphDomains } from './domains.js';
import { buildViewMeta, type ViewMetaRowLike } from '../../../kernel/contracts/index.js';
import { sourceKey } from '../storylines/aggregation.js';
import { readDiagnosedAggregation, type Inspection } from '../storylines/diagnosticRepository.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { routeKey, type RoutingCandidate } from '../storylines/ruleRouting.js';
import { isAssetKind } from '../storylines/signals.js';

export type SourceKind = RoutingCandidate['kind'];
/** 按成员类型分派出要查的 id：资产只含文档/讨论，会议问题查账本，会议信号不从这两张表取详情。 */
export function sourceIdLists(records: ReadonlyArray<{ kind: string; id: string }>) {
  return {
    assets: records.filter((n) => isAssetKind(n.kind)).map((n) => n.id),
    questions: records.filter((n) => n.kind === 'meeting_question').map((n) => n.id),
  };
}
export interface SourceRef {
  id: string;
  kind: SourceKind;
}
export interface DimensionValue {
  id: string;
  label: string;
}
interface SourceDetails extends ViewMetaRowLike, SourceRef {
  group_id?: string | null;
  confidentiality?: string | null;
  parties?: string[];
}

/** 总览仅需要来源新鲜度及待确认关系数，省去逐文档查询关系方和讨论组。 */
export async function readSourceDetails(
  db: StorylineQueryClient,
  ws: string,
  records: readonly SourceRef[],
  mode: 'meta' | 'nodes',
) {
  const { assets, questions } = sourceIdLists(records);
  if (!assets.length && !questions.length) return new Map<string, SourceDetails>();
  const nodeColumns = mode === 'nodes' ? `, a.confidentiality, a.metadata->'discussion'->>'groupId' AS group_id,
      ARRAY(SELECT DISTINCT f.value FROM content_document_facets f WHERE (f.workspace_id,f.asset_id)=(a.workspace_id,a.id)
            AND f.kind='party' ORDER BY f.value) AS parties` : '';
  const metaRows = await db.query(
    `SELECT a.id, a.updated_at, a.created_at, a.metadata->'analysis'->'_generated'->>'by' AS source,
      CASE WHEN a.source_kind='discussion' THEN 'discussion' ELSE 'document' END AS kind,
      NULL::text AS display_state, 0 AS proposed_relation_count${nodeColumns}
    FROM assets a WHERE a.workspace_id=$1 AND a.id=ANY($2::text[])
    UNION ALL SELECT q.id::text,q.updated_at,q.created_at,q.source,'meeting_question',
      q.display_state,q.proposed_relation_count${mode === 'nodes' ? ",NULL,NULL,'{}'::text[]" : ''}
    FROM v_question_ledger q WHERE q.workspace_id=$1 AND q.id::text=ANY($3::text[])`,
    [ws, assets, questions],
  );
  return new Map((metaRows.rows as SourceDetails[]).map((r) => [sourceKey(r), r]));
}

export async function loadBaseProjection(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  source?: SourceKind,
  meetingOnly = false,
  inspection?:Inspection,
) {
  const { inputs, view, catalog, diagnostics, byLine, aliases, excluded } = await readDiagnosedAggregation(
    db,
    ws,
    scope,
    new Date(),
    meetingOnly ? ['meeting_question', 'meeting_signal'] : source ? [source] : undefined,
    inspection,
  );
  const records = inputs.candidates;
  const details = await readSourceDetails(db, ws, records, 'nodes');
  const review = new Map(view.review.map((r) => [sourceKey(r), r.reason]));
  const lineMemberships = new Map<string, string[]>();
  const groupByLine = new Map<string, typeof view.groups>();
  for (const g of view.groups) {
    for (const key of g.lines) {
      const groups = groupByLine.get(key) ?? [];
      groups.push(g);
      groupByLine.set(key, groups);
    }
  }
  const diagnosis = new Map(diagnostics.lines.map((d) => [d.key, d]));
  const knownSubjects = new Set(catalog.subjects.map((s) => s.id));
  const decisions = new Map(records.flatMap(n =>
    n.kind === 'meeting_signal' && n.signalType === 'decision' && n.meetingId && !n.projectConflict
      ? [[n.id,n] as const] : []));
  const lines = view.lines.map((l) => {
    for (const m of l.members) {
      const node = sourceKey(m),
        keys = lineMemberships.get(node) ?? [];
      keys.push(l.key);
      lineMemberships.set(node, keys);
    }
    const d = diagnosis.get(l.key)!;
    // 编辑排除和范围过滤均先于关系展示，旧节点不可见时不返回引用。
    const ids = new Set(l.members.flatMap(m=>m.kind==='meeting_signal' && decisions.has(m.id) ? [m.id] : []));
    const decisionLinks = [...ids].sort().flatMap(id=>{
      const node=decisions.get(id)!;
      return (node.predecessors??[]).flatMap(({id:priorId,rel})=>{
        const prior=decisions.get(priorId);
        return ids.has(priorId) && prior && prior.project===node.project && prior.meetingId!==node.meetingId
          ? [{id,priorId,rel}] : [];
      });
    });
    return {
      lineId: lineId(ws, l.key),
      ...(decisionLinks.length ? {decisionLinks} : {}),
      key: l.key,
      label: l.label,
      subjectIds: l.subjects.filter((id) => knownSubjects.has(id)),
      topicId: l.topicId,
      fixed: l.fixed,
      facet: l.facet ?? null,
      groupIds: (groupByLine.get(l.key) ?? []).map((g) => g.id),
      memberCount: l.members.length,
      status: d.status,
      flags: d.flags,
      dirtyReasons: d.dirtyReasons,
      splitPeers: d.splitPeers,
      okrMatches: d.okrMatches,
      signal: d.signal,
      content: d.content,
      members: l.members,
    };
  });
  const nodes = records.map((n) => {
    const key = sourceKey(n),
      detailsRow = details.get(key);
    return {
      id: n.id,
      kind: n.kind,
      title: n.title,
      meetingId: n.meetingId ?? null,
      agendaId: n.agendaId,
      at: n.at,
      subjects: n.subjects,
      signalTier: n.signalTier ?? null,
      pinned: n.pinned ?? false,
      facets: n.facets ?? [],
      signalType: n.kind === 'meeting_signal' ? n.signalType : null,
      scopeIds: n.kind === 'meeting_signal' ? n.scopeIds : [],
      parties: detailsRow?.parties ?? [],
      groupId: detailsRow?.group_id ?? null,
      confidentiality: detailsRow?.confidentiality ?? null,
      lineKeys: lineMemberships.get(key) ?? [],
      reviewReason: n.projectConflict ? 'project-conflict' : review.get(key) ?? null,
    };
  });
  const nodeByKey = new Map(nodes.map((n) => [sourceKey(n), n]));
  // Count a source's outstanding relations once even when it appears on several lines.
  function meta(refs: Iterable<SourceRef>, additionalRows: ViewMetaRowLike[] = []) {
    const keys = new Set(Array.from(refs, sourceKey));
    return buildViewMeta([...Array.from(keys, k => details.get(k) ?? {}), ...additionalRows]);
  }
  const usedSubjects = new Set(lines.flatMap((l) => l.subjectIds));
  const usedTopics = new Set(lines.map((l) => l.topicId));
  const subjects = catalog.subjects.filter((s) => usedSubjects.has(s.id));
  const graphCatalog = await readGraphDomains(db, ws, usedSubjects);
  return {
    lines,
    excluded,
    availability: inputs.availability,
    growth: inputs.growth,
    profiles: inputs.profiles,
    aliases,
    nodes,
    nodeByKey,
    // 仅供同一可见投影内的议题归组使用，不作为成员字段返回。
    issueHints: new Map(records.flatMap(n => {
      const kind = n.kind === 'meeting_question' ? 'question' : n.kind === 'meeting_signal' ? n.signalType : undefined;
      if (!kind || !n.meetingId) return [];
      const key = sourceKey(n);
      const blocked = !!n.projectConflict || excluded?.has(key) || review.get(key) === 'protected';
      return [[kind + ':' + n.id, { project: n.project, projectName: n.projectName, signalTurn: n.signalTurn, agendaId: n.agendaId, agenda: n.agendaId ? n.agenda : undefined, blocked }] as const];
    })),
    signalDecisions: new Map(records.flatMap(n =>
      n.kind === 'meeting_signal' && n.decision && !n.projectConflict &&
      ['assumption', 'tension', 'judgment', 'counterfactual'].includes(n.signalType)
        ? [[n.signalType + ':' + n.id, n.decision] as const] : [])),
    meta,
    domains: graphCatalog.tree,
    graphCatalog,
    okrRouting: { rules: inputs.rules, byLine },
    routeGoals: new Map(inputs.rules.filter(r => r.goal?.trim()).map(r => [routeKey(r.id), r.goal!.trim()])),
    routeDimensions: new Map(inputs.rules.filter(r => r.dimension?.trim()).map(r => [routeKey(r.id), r.dimension!.trim()])),
    routeGroups: new Map(inputs.rules.filter(r => r.conceptGroup?.trim()).map(r => [routeKey(r.id), r.conceptGroup!.trim()])),
    groups: view.groups,
    origins: view.origins,
    counts: diagnostics.counts,
    reviewCount: review.size,
    subjects,
    topics: catalog.issues.filter((t) => usedTopics.has(t.id)).map(({ id, label }) => ({ id, label })),
  };
}
export type KnowledgeProjection = Awaited<ReturnType<typeof loadBaseProjection>>;
export type KnowledgeNode = KnowledgeProjection['nodes'][number];
export type KnowledgeLine = KnowledgeProjection['lines'][number];

export function lineSummary({ members, ...summary }: KnowledgeLine) {
  return summary;
}

// Discovery always reads the base. Shared subscriptions are applied once, after visibility and ownership.
export async function loadKnowledgeProjection(...args: Parameters<typeof loadBaseProjection>): Promise<KnowledgeProjection> {
  const p=await loadBaseProjection(...args);
  if(!p.lines.length)return p;
  const {withIndexedAngles}=await import('./angleProjection.js');
  return withIndexedAngles(args[0],args[1],args[2],p);
}

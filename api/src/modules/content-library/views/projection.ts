import { buildViewMeta, type ViewMetaRowLike } from '../../../kernel/contracts/index.js';
import { sourceKey } from '../storylines/aggregation.js';
import { readDiagnosedAggregation } from '../storylines/diagnosticRepository.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import type { RoutingCandidate } from '../storylines/ruleRouting.js';

export type SourceKind = RoutingCandidate['kind'];
export interface SourceRef {
  id: string;
  kind: SourceKind;
}
export interface DimensionValue {
  id: string;
  label: string;
}
interface SourceDetails extends ViewMetaRowLike, SourceRef {
  group_id: string | null;
  confidentiality: string | null;
  parties: string[];
}

export async function loadKnowledgeProjection(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  source?: SourceKind,
) {
  const { inputs, view, catalog, diagnostics } = await readDiagnosedAggregation(
    db,
    ws,
    scope,
    new Date(),
    source ? [source] : undefined,
  );
  const records = inputs.candidates;
  // Reuse only currently visible IDs. Meeting question IDs and asset IDs have distinct namespaces.
  const metaRows = await db.query(
    `SELECT a.id, a.updated_at, a.created_at, a.metadata->'analysis'->'_generated'->>'by' AS source,
      CASE WHEN a.source_kind='discussion' THEN 'discussion' ELSE 'document' END AS kind,
      a.confidentiality, a.metadata->'discussion'->>'groupId' AS group_id,
      ARRAY(SELECT DISTINCT f.value FROM content_document_facets f WHERE (f.workspace_id,f.asset_id)=(a.workspace_id,a.id)
            AND f.kind='party' ORDER BY f.value) AS parties, NULL::text AS display_state, 0 AS proposed_relation_count
    FROM assets a WHERE a.workspace_id=$1 AND a.id=ANY($2::text[])
    UNION ALL SELECT q.id::text,q.updated_at,q.created_at,q.source,'meeting_question',NULL,NULL,'{}'::text[],q.display_state,q.proposed_relation_count
    FROM v_question_ledger q WHERE q.workspace_id=$1 AND q.id::text=ANY($3::text[])`,
    [
      ws,
      records.filter((n) => n.kind !== 'meeting_question').map((n) => n.id),
      records.filter((n) => n.kind === 'meeting_question').map((n) => n.id),
    ],
  );
  const details = new Map((metaRows.rows as SourceDetails[]).map((r) => [sourceKey(r), r]));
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
  const lines = view.lines.map((l) => {
    for (const m of l.members) {
      const node = sourceKey(m),
        keys = lineMemberships.get(node) ?? [];
      keys.push(l.key);
      lineMemberships.set(node, keys);
    }
    const d = diagnosis.get(l.key)!;
    return {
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
      at: n.at,
      subjects: n.subjects,
      signalTier: n.signalTier ?? null,
      pinned: n.pinned ?? false,
      facets: n.facets ?? [],
      parties: detailsRow?.parties ?? [],
      groupId: detailsRow?.group_id ?? null,
      confidentiality: detailsRow?.confidentiality ?? null,
      lineKeys: lineMemberships.get(key) ?? [],
      reviewReason: review.get(key) ?? null,
    };
  });
  const nodeByKey = new Map(nodes.map((n) => [sourceKey(n), n]));
  // Count a source's outstanding relations once even when it appears on several lines.
  function meta(refs: Iterable<SourceRef>) {
    const keys = new Set(Array.from(refs, sourceKey));
    return buildViewMeta([...keys].map((k) => details.get(k) ?? {}));
  }
  const usedSubjects = new Set(lines.flatMap((l) => l.subjectIds));
  const usedTopics = new Set(lines.map((l) => l.topicId));
  const subjects = catalog.subjects.filter((s) => usedSubjects.has(s.id));
  const domainRows = await db.query(
    `SELECT external_id AS id,kind,data FROM content_dashboard_config
    WHERE workspace_id=$1 AND kind IN ('domain','override') ORDER BY external_id,kind`,
    [ws],
  );
  const overrides = new Map(
    domainRows.rows.filter((r) => r.kind === 'override').map((r) => [r.id, r.data.domainId]),
  );
  const domains = domainRows.rows
    .filter((r) => r.kind === 'domain')
    .map((r) => ({
      id: String(r.id),
      name: String(r.data.name ?? r.id),
      subjectIds: subjects
        .filter((s) =>
          overrides.has(s.name) ? overrides.get(s.name) === r.id : (r.data.subjects ?? []).includes(s.name),
        )
        .map((s) => s.id),
    }))
    .filter((d) => d.subjectIds.length);
  return {
    lines,
    nodes,
    nodeByKey,
    meta,
    domains,
    groups: view.groups,
    origins: view.origins,
    counts: diagnostics.counts,
    reviewCount: review.size,
    subjects,
    topics: catalog.issues.filter((t) => usedTopics.has(t.id)).map(({ id, label }) => ({ id, label })),
  };
}
export type KnowledgeProjection = Awaited<ReturnType<typeof loadKnowledgeProjection>>;
export type KnowledgeNode = KnowledgeProjection['nodes'][number];
export type KnowledgeLine = KnowledgeProjection['lines'][number];

export function lineSummary({ members, ...summary }: KnowledgeLine) {
  return summary;
}

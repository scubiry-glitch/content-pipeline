import { ownerIds, uniqueOwners } from './subjectRouting.js';
import { extendAnchors } from './extendAnchors.js';
import { discoverLines } from './discovery.js';
import { arrivalPositions, growthDelta, readGrowthState } from './growthJournal.js';
import {
  deriveIssueLines,
  projectAggregation,
  sourceKey,
  type AggregateLine,
  type Catalog,
  type Evidence,
  type Issue,
} from './aggregation.js';
import { applyDecisions, editorialReady, readDecisions, type MemberDecision } from './editorial.js';
import { assignGraphLineSubject, graphAssignmentsReady, readSubjectAssignments } from './subjectAssignments.js';
import { ingestTopicLineage, type StorylineQueryClient } from './repository.js';
import { scopedQuestionLines } from '../topics/projection.js';
import { loadRoutingInputs } from './routingInputs.js';
import { patternTest, planSubjectRoutes, routeKey, type RoutedLine } from './ruleRouting.js';

export async function loadCatalog(db: StorylineQueryClient, ws: string): Promise<Catalog> {
  const subjects = await db.query(
    `SELECT id,name FROM kernel_registry_entries WHERE workspace_id=$1 AND kind='entity'
    AND role='subject' AND state='confirmed' ORDER BY id`,
    [ws],
  );
  const issues = await db.query(
    `WITH RECURSIVE entries AS (
      SELECT id,workspace_id,kind,name,state,merged_into,axis FROM kernel_registry_entries
      WHERE workspace_id=$1 OR workspace_id IN (SELECT id FROM _shared_workspace_ids)
    ), resolved(origin,id) AS (
      SELECT id,id FROM entries WHERE kind IN ('topic','axis')
      UNION SELECT r.origin,n.merged_into FROM resolved r JOIN entries n ON n.id=r.id WHERE n.state='merged'
    ) SELECT t.id,t.name AS label, ARRAY(SELECT origin FROM resolved WHERE id=t.id ORDER BY origin) AS origins,
      ARRAY(SELECT DISTINCT name FROM (
        SELECT old.name FROM resolved r JOIN entries old ON old.id=r.origin WHERE r.id=t.id
        UNION SELECT a.alias FROM resolved r JOIN kernel_registry_aliases a ON a.entry_id=r.origin
        WHERE r.id=t.id AND (a.workspace_id=$1 OR a.workspace_id IN (SELECT id FROM _shared_workspace_ids))
      ) names ORDER BY name) AS aliases,
      coalesce((SELECT jsonb_agg(g ORDER BY g.id) FROM (SELECT DISTINCT axis.id,axis.name,axis.axis
        FROM resolved topic JOIN kernel_registry_mounts m ON m.topic_id=topic.origin AND m.state='active'
        JOIN resolved target ON target.origin=m.node_id JOIN entries axis ON axis.id=target.id
        WHERE topic.id=t.id AND axis.kind='axis' AND axis.state='confirmed'
          AND (m.workspace_id=$1 OR m.workspace_id IN (SELECT id FROM _shared_workspace_ids))) g),'[]') AS groups
    FROM entries t WHERE t.kind='topic' AND t.state='confirmed' ORDER BY t.id`,
    [ws],
  );
  return { subjects: subjects.rows as Catalog['subjects'], issues: issues.rows as Issue[] };
}

interface Stored {
  id: string;
  topic_key: string;
  label: string;
  topic_id: string | null;
  fixed: boolean;
  archived: boolean;
  merged_into: string | null;
  members: { memberId: string; kind: string; id: string; subject: string | null; route: string | null }[];
}
async function readStored(db: StorylineQueryClient, ws: string, scope: string | null): Promise<Stored[]> {
  return (
    await db.query(
      `SELECT s.id,s.topic_key,s.label,s.topic_id,s.merged_into,s.health_state IN ('dead','archived') AS archived,
      (s.label_source='manual' OR s.topic_assignment='manual' OR s.health_state IN ('dead','archived') OR coalesce(bool_or(m.pinned),false)) AS fixed,
      coalesce(jsonb_agg(jsonb_build_object('memberId',m.id,'kind',m.source_kind,'id',m.source_id,'subject',m.event->>'subjectId',
        'route',m.event->>'routeId') ORDER BY m.ordinal,m.id) FILTER (WHERE m.id IS NOT NULL),'[]') AS members
    FROM content_storylines s LEFT JOIN content_storyline_members m ON m.workspace_id=s.workspace_id AND m.storyline_id=s.id
    WHERE s.workspace_id=$1 AND s.scope_id IS NOT DISTINCT FROM $2::uuid AND (s.topic_id IS NOT NULL OR s.topic_key LIKE 'agg:%' OR s.topic_key LIKE 'route:%')
    GROUP BY s.id ORDER BY s.topic_key`,
      [ws, scope],
    )
  ).rows as Stored[];
}

type Inputs = Pick<Awaited<ReturnType<typeof loadRoutingInputs>>, 'rules' | 'candidates'> & {
  growth?: boolean;
  subjectOrigins?: ReadonlyMap<string,string>;
  profiles?: { id: string; name: string }[];
};
function routeAnchor(line: RoutedLine): AggregateLine {
  const key = routeKey(line.route.id);
  return {
    key,
    label: line.route.label,
    topicId: line.route.topicId,
    subjects: [line.route.subjectId],
    fixed: true,
    members: line.nodes.map((node) => ({ node, origins: [key] })),
  };
}

export async function prepareAggregation(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  inputs: Inputs,
  routes: RoutedLine[],
  decisions?: MemberDecision[],
  reasons?: Map<string, string>,
) {
  const catalog = await loadCatalog(db, ws);
  for (const {id, name} of inputs.profiles ?? []) {
    if (!catalog.subjects.some(s => s.id === id)) catalog.subjects.push({id, name});
  }
  const rows = await readStored(db, ws, scope);
  const stored = new Map(rows.map((row) => [row.topic_key, row]));
  const visible = new Map(inputs.candidates.map((n) => [sourceKey(n), n]));
  const routeSubjects = new Map(inputs.rules.map((r) => [r.id, r.subjectId]));
  const reviewed = await scopedQuestionLines(db, ws, scope, catalog, visible);
  const assignments = await readSubjectAssignments(db, ws, scope);
  const edits = decisions ?? await readDecisions(db, ws, scope);
  const editedKeys = new Set([...assignments.keys(), ...edits.map(e => e.key)]);
  if (reviewed.assigned.size && await editorialReady(db)) {
    const goals = await db.query(
      'SELECT line_key FROM content_storyline_confirmed_goals WHERE workspace_id=$1 AND scope_id=$2', [ws, scope],
    );
    for (const goal of goals.rows) editedKeys.add(goal.line_key);
  }
  const routeLines = routes.filter((l) => !stored.get(routeKey(l.route.id))?.merged_into).map(routeAnchor);
  const anchors = [
    ...reviewed.lines,
    ...routeLines.map(line => ({
      ...line,
      members: line.members.filter(m => !reviewed.blocked(m.node, line.topicId)),
    })).filter(line => line.members.length),
  ];
  const base: AggregateLine[] = [];
  const previousEvidence = new Set<string>();
  const currentSubjects = uniqueOwners(catalog.subjects);
  const issues = new Map(
    catalog.issues.flatMap((issue) => (issue.origins ?? [issue.id]).map((origin) => [origin, issue] as const)),
  );
  for (const row of rows) {
    if (row.merged_into) continue;
    const keepOriginal = row.fixed || editedKeys.has(row.topic_key);
    const members = row.members.flatMap((m) => {
      const node = visible.get(sourceKey(m));
      if (!node) return [];
      const destination = node.kind === 'meeting_question' && reviewed.assigned.get(node.id);
      if (destination && !keepOriginal && row.topic_key.startsWith('agg:')) {
        // Preserve raw source links when the reviewed line replaces an automatic grouping.
        for (const member of destination) {
          member.origins.push(row.topic_key);
          (member.memberIds ??= []).push(m.memberId);
        }
        return [];
      }
      if (!keepOriginal && reviewed.blocked(node, issues.get(row.topic_id ?? '')?.id ?? null)) return [];
      return [{ node, origins: [row.topic_key], memberIds: [m.memberId] }];
    });
    if (!members.length) continue;
    const subjects = [
      ...new Set(
        row.members.flatMap((m) => (m.subject ? [inputs.subjectOrigins?.get(m.subject) ?? m.subject] : m.route ? (routeSubjects.get(m.route) ?? []) : [])),
      ),
    ].sort();
    if (!subjects.length) {
      for (const subject of new Set(
        members.flatMap((m) => ownerIds(m.node, currentSubjects)),
      ))
        subjects.push(subject);
      subjects.sort();
    }
    // Manually assigned legacy lines may have an atomic meeting chain as well. Keep such lines intact.
    const line = {
      key: row.topic_key,
      topicId: issues.get(row.topic_id ?? '')?.id ?? null,
      label: row.label,
      subjects,
      members,
      fixed:
        row.fixed ||
        row.topic_key.startsWith('route:') ||
        members.length !== row.members.length ||
        !subjects.length ||
        !issues.has(row.topic_id ?? ''),
    };
    if (!row.topic_key.startsWith('agg:')) for (const m of members) previousEvidence.add(sourceKey(m.node));
    if (line.fixed) anchors.push(line);
    else base.push(line);
  }
  // Stored manual names and topic clears take precedence over simulated route labels.
  const fixedByKey = new Map<string, AggregateLine>();
  for (const anchor of anchors) {
    const prior = fixedByKey.get(anchor.key);
    fixedByKey.set(anchor.key, prior ? { ...anchor, members: [...prior.members, ...anchor.members] } : anchor);
  }
  const derived = deriveIssueLines(
    inputs.candidates.filter((n) => !previousEvidence.has(sourceKey(n))),
    catalog,
    [...fixedByKey.values()],
    reviewed.blocked,
  );
  const writable = derived.lines.filter((l) => !l.fixed && !stored.get(l.key)?.merged_into);
  // Hide already merged managed keys. Retain unmatched current evidence as references for review.
  const held = derived.lines
    .filter((l) => stored.get(l.key)?.merged_into)
    .flatMap((l) =>
      l.members.map(({ node }) => ({ kind: node.kind, id: node.id, origins: [], reason: 'topic' as const })),
    );
  const existingMembers = new Set(base.flatMap((line) => line.members.map((m) => sourceKey(m.node))));
  const unassigned = derived.review.filter(ref => !existingMembers.has(sourceKey(ref)));
  // 自动线先按原始来源恢复身份，再由 applyDecisions 排除指定成员。否则两场中移除一场后无法撤销。
  const active = derived.lines.filter((l) => !stored.get(l.key)?.merged_into);
  const formalKeys = new Set([...active, ...base].map((l) => l.key));
  const rejected = new Set(
    edits.filter((e) => !e.key.startsWith('auto:') && (!e.included || formalKeys.has(e.key))).map(sourceKey),
  );
  const previous = inputs.growth ? await readGrowthState(db, ws, scope) : new Map();
  const positions = arrivalPositions(inputs.candidates, previous);
  const pending = !inputs.growth
    ? []
    : unassigned.flatMap((ref) => {
        const node = visible.get(sourceKey(ref));
        return node && ref.reason !== 'protected' && !rejected.has(sourceKey(ref)) ? [node] : [];
      });
  let families = new Map<string, string>();
  if (pending.length) {
    const { visibleFamilies } = await import('../../meeting-notes/index.js');
    families = await visibleFamilies(db, ws, [...positions.keys()]);
  }
  const excluded = new Map(inputs.rules.map((r) => [routeKey(r.id), patternTest(r.excludeAny)]));
  const pinned = new Set(edits.map(sourceKey));
  const extended = extendAnchors(
    active,
    pending,
    (line, node) =>
      pinned.has(sourceKey(node)) ||
      !!stored.get(line.key)?.archived ||
      !!excluded.get(line.key)?.([node.title, node.goal, node.summary].join('\n')) ||
      reviewed.blocked(node, line.topicId),
    families,
  );
  const auto = discoverLines(extended.pending, currentSubjects, positions).filter(
    (l) => new Set(l.members.map((m) => families.get(m.node.meetingId!) ?? m.node.meetingId)).size >= 2,
  );
  const joined = new Set([
    ...extended.joined,
    ...auto.flatMap((l) => l.members.map((m) => sourceKey(m.node))),
  ]);
  const result = projectAggregation(
    [...base, ...auto, ...extended.lines],
    catalog,
    [...unassigned.filter(ref => !joined.has(sourceKey(ref))), ...held],
  );
  const rawKeys = new Set([
    ...result.lines.flatMap((l) => l.members.flatMap((m) => m.origins)),
    ...result.review.flatMap((r) => r.origins),
  ]);
  const adjusted = applyDecisions(result.lines, result.review, edits, visible);
  if (reasons) {
    const manual = new Set(edits.filter(e => e.included).map(e => JSON.stringify([e.key, sourceKey(e)])));
    const historical = new Set(rows.flatMap(r => r.members.map(m => JSON.stringify([r.topic_key, sourceKey(m)]))));
    const accepted = new Set(reviewed.lines.flatMap(l => l.members.map(m => sourceKey(m.node))));
    for (const line of adjusted.lines) for (const { node } of line.members) {
      const key = sourceKey(node), pair = JSON.stringify([line.key, key]);
      let why = '历史依据未知';
      if (manual.has(pair)) why = '人工纳入';
      else if (historical.has(pair)) why = '历史成员保留';
      else if (extended.joined.has(key))
        why = node.predecessors?.length ? '前序决定接续' : node.decision ? '同场决定关联' : '议程接续';
      else if (accepted.has(key)) why = '已审核议题';
      else if (line.key.startsWith('auto:')) why = '跨会发现';
      else if (line.key.startsWith('agg:')) why = '主体与议题聚合';
      reasons.set(pair, why);
    }
  }
  const view = {
    lines: adjusted.lines.map((l) => ({
      key: l.key,
      topicId: l.topicId,
      label: l.label,
      subjects: assignments.has(l.key) ? [assignments.get(l.key)!] : l.subjects,
      fixed: l.fixed,
      facet: l.facet,
      members: l.members.map((m) => ({
        kind: m.node.kind,
        id: m.node.id,
        origins: m.origins,
        memberIds: m.memberIds ?? [],
      })),
    })),
    groups: result.groups,
    review: adjusted.review,
    origins: [...rawKeys].sort().map((key) => ({ key, id: stored.get(key)?.id ?? null })),
  };
  return {
    catalog,
    get growthChanges() {
      return inputs.growth ? growthDelta(inputs.candidates, previous, positions, adjusted.lines).changes : [];
    },
    writable,
    stored,
    view,
    summary: {
      lines: view.lines.length,
      groups: view.groups.length,
      review: view.review.length,
      memberships: view.lines.reduce((sum, l) => sum + l.members.length, 0),
    },
  };
}

/** The database retains the canonical issue/evidence edges. Splits and deduplication project these durable origins. */
export async function writeAggregationEvidence(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  prepared: Awaited<ReturnType<typeof prepareAggregation>>,
) {
  const topics = [];
  for (const line of prepared.writable) {
    const prior = prepared.stored.get(line.key);
    if (prior?.fixed || prior?.merged_into || !line.topicId) continue;
    const known = new Set(prior?.members.map(sourceKey));
    const label = [...line.label].slice(0, 200).join('');
    if (
      prior?.topic_id === line.topicId &&
      prior.label === label &&
      line.members.every((m) => known.has(sourceKey(m.node)))
    )
      continue;
    const extraMembers = line.members.map(({ node }) => ({
      sourceKind: node.kind,
      sourceId: node.id,
      role: node.kind === 'meeting_question' ? 'question' : 'evidence',
      decisionId: null,
      at: node.at && Number.isFinite(Date.parse(node.at)) ? new Date(node.at).toISOString() : null,
      pinned: false,
      event: { sourceKind: node.kind, sourceId: node.id, subjectId: line.subjects[0],
        ...(node.kind === 'meeting_signal' ? { signalType: node.signalType, title: node.title } : {}) },
    }));
    topics.push({
      identityKey: line.key,
      topic: label,
      confirmedTopicId: line.topicId,
      birthMeetingId: null,
      healthState: 'alive' as const,
      lastActiveAt:
        extraMembers
          .flatMap((m) => m.at ?? [])
          .sort()
          .at(-1) ?? null,
      mentionCount: extraMembers.length,
      chain: [],
      extraMembers,
    });
  }
  const written = await ingestTopicLineage(db, { workspaceId: ws, scopeId: scope, topics });
  return { ...prepared.summary, evidenceLinesWritten: written.upserted, membersWritten: written.membersWritten };
}

export async function readAggregation(db: StorylineQueryClient, ws: string, scope: string | null) {
  const inputs = await loadRoutingInputs(db, ws, scope);
  const routes = planSubjectRoutes(inputs.rules, inputs.candidates).changed.flatMap((s) => s.lines);
  return (await prepareAggregation(db, ws, scope, inputs, routes)).view;
}

// Validate the displayed key under the same lock used by rule rebuilds. The caller owns the workspace transaction.
export async function moveGraphLine(
  db: StorylineQueryClient, ws: string, scopeId: string | null, key: string, subjectId: string,
) {
  if (!(await graphAssignmentsReady(db))) {
    throw Object.assign(new Error('当前库尚未启用故事线移线'), { statusCode: 409 });
  }
  if (scopeId) {
    const scope = await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2 FOR SHARE', [ws,scopeId]);
    if (!scope.rows.length) return undefined;
  }
  const lock = JSON.stringify(['storyline-rules', ws, scopeId]);
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [lock]);
  const view = await readAggregation(db, ws, scopeId);
  if (!view.lines.some(l => l.key === key)) return undefined;
  return assignGraphLineSubject(db, ws, scopeId, key, subjectId);
}

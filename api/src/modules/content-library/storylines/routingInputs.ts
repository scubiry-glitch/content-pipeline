import { gateSignals } from './diagnostics.js';
import type { StorylineQueryClient } from './repository.js';
import { planSubjectRoutes, type ConfirmedRoute, type RoutingCandidate } from './ruleRouting.js';
import { loadSignalCandidates, nodeVisibility } from './signalCandidates.js';
import { SIGNAL_SOURCE, signalTypesEnabled, type SignalType } from './signals.js';

import { registeredSubjects, resolvedRegistry, subjectIndex, subjectKey as normalize, type SubjectEntry } from '../../../kernel/registry/identity.js';
import { bindSubjects, candidateResolver } from './subjectRouting.js';

// Read compatibility only. No registration or alias writes, including in rollback mode.
export function routingSubjects(names: string[], aliases: Array<[string, string]>) {
  const dictionary = new Map<string, Set<string>>();
  for (const [alias, canonical] of [...names.map(name => [name, name]), ...aliases]) {
    const key = normalize(alias);
    if (!key) continue;
    const entries = dictionary.get(key) ?? new Set<string>();
    entries.add(canonical);
    dictionary.set(key, entries);
  }
  const searchable = [...dictionary.keys()].filter(key => key.length >= 2);
  return (explicit: string[], title: string): string[] => {
    const text = normalize(title);
    const keys = [...new Set([...explicit.map(normalize), ...searchable.filter(key => text.includes(key))])];
    return [...new Set(keys.flatMap(key => {
      const names = dictionary.get(key);
      return names?.size === 1 ? [...names] : [];
    }))].sort();
  };
}

function legacyResolver(rules: ConfirmedRoute[], entries: SubjectEntry[], profiles: {name:string;aliases:string[]}[]) {
  const registered = routingSubjects(
    rules.flatMap(rule => rule.subjectsAny),
    entries.flatMap(e => [e.name,...e.aliases].map(a => [a,e.name] as [string,string])),
  );
  const inferred = routingSubjects(profiles.map(p => p.name),
    profiles.flatMap(p => p.aliases.map(a => [a,p.name] as [string,string])));
  return (names:string[], text:string) => ({
    subjects:[...new Set([...registered(names,text), ...inferred(names,text)])].sort(),
  });
}

export async function loadRoutingRules(db: StorylineQueryClient, workspaceId: string) {
  const config = await db.query(resolvedRegistry + `
    SELECT c.external_id, c.data, topic.id AS topic_id, topic.name AS label, s.id AS subject_id, s.name AS subject
    FROM content_dashboard_config c
    JOIN resolved topic ON topic.origin=c.entry_id AND topic.kind='topic' AND topic.state='confirmed'
    JOIN resolved s ON s.origin=c.subject_id AND s.kind='entity' AND s.state='confirmed'
    WHERE c.workspace_id=$1 AND c.kind='route' ORDER BY c.external_id`, [workspaceId]);
  const {entries, subjectOrigins} = await registeredSubjects(db,workspaceId);
  const index = subjectIndex(workspaceId,entries);
  const byId = new Map(entries.map(e => [e.id,e.name]));
  const rules: ConfirmedRoute[] = config.rows.map(r => {
    const raw: string[] = r.data.subjectsAny ?? [];
    const bindings = bindSubjects(index, r.subject_id, raw.length ? raw : [r.subject]);
    const names = bindings.map(b => 'subjectId' in b ? byId.get(b.subjectId) ?? b.term : b.term);
    return {
      id: r.external_id, subjectId: r.subject_id, topicId: r.topic_id, label: r.label, priority: r.data.priority, goal: r.data.goal, dimension: r.data.dimension,
      conceptGroup: typeof r.data.conceptGroup === 'string' ? r.data.conceptGroup : undefined,
      subjectName: r.subject, subjectsAny: [...new Set(names)].sort(), bindings,
      matchAny: r.data.matchAny, excludeAny: r.data.excludeAny, backbone: r.data.isBackbone,
      backboneMatchAny: r.data.backboneMatchAny, reserved: r.data.isReserved, signal: r.data.signal,
    };
  });
  return { rules, entries, subjectOrigins };
}

type SourceKind = RoutingCandidate['kind'];
export interface RoutingInputOptions {
  /** 覆盖工作区开关，强制加载这些类型的会议信号（只读预演用：开关还没打开时也能看各类型的量）。 */
  signalTypes?: readonly SignalType[];
  /** 历史回放时，在主体推断和归线前限制可见会议。 */
  meetingIds?: ReadonlySet<string>;
  /** 仅在只读预演中从源头移除目标规则及其局部提示词。 */
  omitRule?: string;
}
export async function loadRoutingInputs(
  db: StorylineQueryClient, workspaceId: string, scopeId: string | null, kinds: readonly SourceKind[] = ['document', 'meeting_question', 'discussion', 'meeting_signal'],
  discussionId?: string, options: RoutingInputOptions = {},
) {
  const { rules: allRules, entries, subjectOrigins } = await loadRoutingRules(db, workspaceId);
  const configuredRules = options.omitRule ? allRules.filter(r => r.id !== options.omitRule) : allRules;
  const policy = await db.query(`SELECT settings->'contentLibraryQuality'->'dropLowSignal' AS enabled,
      settings->'contentLibraryQuality'->>'storylineSubjectMode'='legacy' AS legacy_subjects,
      to_regclass('cl_storyline_growth_events') IS NOT NULL AS installed,
      coalesce(settings,'{}'::jsonb) ? 'storylineAutomation' AS has_policy,
      coalesce(settings->'contentLibraryQuality','{}'::jsonb) ? 'storylineSignals' AS has_signals,
      settings->'contentLibraryQuality'->'storylineSignals' AS signals, settings->'storylineAutomation' AS automation,
      (SELECT jsonb_object_agg(t.name,t.cols) FROM (
        SELECT c.relname AS name, jsonb_agg(a.attname) AS cols
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
        WHERE c.relname IN ('mn_open_questions','mn_decisions','mn_commitments','mn_assumptions',
            'mn_tensions','mn_judgments','mn_counterfactuals')
          AND pg_table_is_visible(c.oid) AND NOT a.attisdropped AND a.attnum>0
          AND a.attname IN ('workspace_id','confidentiality','retracted_at','anchor_turns')
        GROUP BY c.relname
      ) t) AS node_columns,
      (SELECT count(*)=4 FROM pg_catalog.pg_attribute
       WHERE attrelid=to_regclass('mn_scopes') AND NOT attisdropped
         AND attname IN ('id','workspace_id','name','kind')) AS has_scopes
    FROM workspaces WHERE id=$1`, [workspaceId]);
  const settings = policy.rows[0];
  const legacy = settings?.legacy_subjects === true;
  const rules: ConfirmedRoute[] = legacy ? configuredRules.map(({bindings, ...rule}) => rule) : configuredRules;
  // Missing settings inherit only storyline growth. Scope automation stays independently opt-in.
  const defaults = settings?.installed === true && settings.has_policy === false &&
    settings.automation == null && (!settings.has_signals || signalTypesEnabled(settings.signals).length > 0);
  const config = defaults ? { growth: true, subjects: true } : settings?.automation;
  const columns: Record<string,string[]> = policy.rows[0]?.node_columns ?? {};
  const outsidePilot = config && Object.hasOwn(config,'pilotScopeId') && (!scopeId || config.pilotScopeId !== scopeId);
  const automation = config?.paused === true || outsidePilot ? undefined : config;
  if (automation?.growth === true && rules.length) {
    const aliases = await db.query(`SELECT entry_id,alias FROM kernel_registry_aliases
      WHERE workspace_id=$1 AND entry_id=ANY($2::uuid[]) ORDER BY entry_id,alias`,
      [workspaceId, rules.map(rule => rule.topicId)]);
    for (const r of rules) {
      r.continuous = true;
      r.aliases = aliases.rows.filter(a => a.entry_id === r.topicId).map(a => a.alias);
    }
  }
  const context = (automation?.subjects === true || automation?.growth === true)
    && kinds.some(k => k === 'meeting_question' || k === 'meeting_signal')
    ? await (await import('../../meeting-notes/index.js')).readStorylineContext(db, workspaceId, scopeId, options.meetingIds) : undefined;
  const profiles = automation?.subjects === true ? context?.profiles ?? [] : [];
  const resolve = legacy ? legacyResolver(rules,entries,profiles) : candidateResolver(workspaceId, [
    ...entries,
    // A newly inferred nickname on a known profile has not been approved as a registry alias.
    ...profiles.filter(p => p.origin === 'inferred').map(p => ({
      workspaceId, id:p.id, name:p.name, aliases:p.aliases, origin:'inferred' as const,
    })),
  ], rules);
  const enabled = policy.rows[0]?.enabled === true;
  // 显式关闭和子类型白名单优先。隐式生长只在未配置时启用全部信号。
  const configured = options.signalTypes ?? signalTypesEnabled((config?.paused || outsidePilot) && config.initializedSignals ? false : settings?.signals ?? (defaults || !!automation?.pilotScopeId));
  const signalTypes = kinds.includes('meeting_signal') ? configured : [];
  const status=(value:boolean)=>!policy.rows.length?'unknown':value?'enabled':'disabled';
  const availability={signals:status(configured.length>0),subjects:status(automation?.subjects===true),growth:status(automation?.growth===true)};
  const candidates: RoutingCandidate[] = [];
  if (kinds.includes('document')) {
    // Only cited public candidates are released from the archive phase. Re-check current visibility at read time.
    const documents = await db.query(`SELECT a.id, a.title, a.signal_tier, (a.pinned IS TRUE OR a.is_pinned IS TRUE) AS pinned,
        ARRAY(SELECT DISTINCT (CASE f.kind WHEN 'city' THEN '城市 · ' ELSE '项目 · ' END || f.value) AS facet FROM content_document_facets f WHERE f.workspace_id=a.workspace_id AND f.asset_id=a.id
              AND f.kind IN ('program','city') ORDER BY facet) AS facets, a.metadata->'archive'->>'documentDate' AS at, a.metadata->'archive'->'signalScore' AS score,
        a.metadata->'archive'->'enrichment'->'fiveW2H' AS context,
        ARRAY(SELECT f.value FROM content_document_facets f WHERE f.workspace_id=a.workspace_id AND f.asset_id=a.id
              AND f.kind IN ('party','program') ORDER BY f.value) AS subjects
      FROM content_document_candidates c JOIN assets a ON (a.workspace_id,a.id)=(c.workspace_id,c.asset_id)
      WHERE c.workspace_id=$1 AND c.facts_state='cited' AND a.confidentiality='public'
        AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
        AND ($2::text IS NULL OR a.metadata->>'scopeId'=$2) ORDER BY a.id`, [workspaceId, scopeId]);
    for (const row of documents.rows) {
      const context = row.context ?? {};
      const goal = typeof context.why === 'string' ? context.why : '';
      const summary = typeof context.what === 'string' ? context.what : '';
      const who = typeof context.who === 'string' ? context.who : '';
      candidates.push({ kind: 'document', id: row.id, title: row.title, goal, summary, at: row.at,
        facets: row.facets, score5: typeof row.score === 'number' ? row.score : undefined, signalTier: row.signal_tier ?? undefined, pinned: row.pinned, ...resolve(row.subjects, row.title + '\n' + who) });
    }
  }
  if (kinds.includes('meeting_question')) {
    // 会议问题只带问题文本与会议名，主体靠文本子串命中已确认名称/别名；把所属分组（项目 / 相关方）的名称一并纳入扫描，
    // 让「问题没提主体、但整场会挂在某个项目/客户 scope 下」的情况也能落到主体上。
    // 只认 kind 为 project / client 的分组：旧主题容器（kind='topic'）不是日常归属，不参与主体补全。表未就绪时退化为空数组。
    // PostgreSQL 在解析阶段就检查表和列，CASE 无法保护缺表的旧库。
    const scopeColumns = policy.rows[0]?.has_scopes === false
      ? "NULL::text AS project, NULL::text AS project_name, ARRAY[]::text[] AS scopes"
      : `(SELECT count(*)>1 FROM mn_scopes s WHERE s.workspace_id=q.workspace_id AND s.id=ANY(q.scope_ids) AND s.kind='project') AS project_conflict,
        (SELECT min(s.id::text) FROM mn_scopes s WHERE s.workspace_id=q.workspace_id AND s.id=ANY(q.scope_ids) AND s.kind='project' HAVING count(*)=1) AS project,
        (SELECT min(s.name) FROM mn_scopes s WHERE s.workspace_id=q.workspace_id AND s.id=ANY(q.scope_ids) AND s.kind='project' HAVING count(*)=1) AS project_name,
        ARRAY(SELECT s.name FROM mn_scopes s WHERE s.workspace_id=q.workspace_id AND s.id=ANY(q.scope_ids) AND s.kind IN ('project','client') ORDER BY s.name) AS scopes`;
    const guard = nodeVisibility(columns.mn_open_questions);
    const visibleQuestion = guard ? ` AND EXISTS (SELECT 1 FROM mn_open_questions x WHERE x.id::text=q.id::text${guard})` : '';
    const questions = await db.query(`SELECT q.id, q.text AS title, q.first_meeting::text AS meeting_id,
        m.title AS meeting, to_char(m.meeting_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at, ${scopeColumns}
      FROM v_question_ledger q LEFT JOIN v_mn_meeting m ON m.workspace_id=q.workspace_id AND m.id::text=q.first_meeting::text
      WHERE q.workspace_id=$1${visibleQuestion} AND ($2::uuid IS NULL OR $2=ANY(q.scope_ids))
      AND (q.first_meeting IS NULL OR EXISTS(SELECT FROM assets visible WHERE visible.workspace_id=$1 AND visible.id=m.id::text
        AND visible.is_hidden IS NOT TRUE AND visible.is_deleted IS NOT TRUE AND visible.confidentiality IN ('internal','public')
        AND visible.metadata->>'archived' IS DISTINCT FROM 'true')) ORDER BY q.id`, [workspaceId, scopeId]);
    for (const row of questions.rows) {
      const scopes = Array.isArray(row.scopes) ? row.scopes.filter((s: unknown) => typeof s === 'string') : [];
      candidates.push({ kind: 'meeting_question', id: row.id, title: row.title, at: row.at,
        ...(row.project_conflict ? {projectConflict:true} : {}),
        ...(automation?.growth === true ? {meetingId:row.meeting_id, project:row.project ?? undefined, projectName:row.project_name ?? undefined} : {}),
        ...resolve([], [row.title, row.meeting, ...scopes].join('\n'), row.project_conflict ? undefined : row.project) });
    }
  }
  if (kinds.includes('discussion')) {
    const discussions = await db.query(`SELECT a.id, a.title, a.metadata->'discussion' AS discussion, a.signal_tier,
        (a.pinned IS TRUE OR a.is_pinned IS TRUE OR EXISTS (
          SELECT 1 FROM content_dashboard_config c WHERE c.workspace_id=a.workspace_id AND c.kind='pin'
          AND c.external_id=a.id AND c.data->'pinned'='true'::jsonb)
        OR EXISTS (SELECT 1 FROM content_storyline_members m JOIN content_storylines s
          ON s.workspace_id=m.workspace_id AND s.id=m.storyline_id
          WHERE m.workspace_id=a.workspace_id AND m.source_kind='discussion' AND m.source_id=a.id AND m.pinned
            AND s.merged_into IS NULL AND s.scope_id IS NOT DISTINCT FROM $2::uuid)) AS pinned,
        a.metadata->'qualityReview'->'score'->'score5' AS review_score,
        a.metadata->'qualityReview'->>'needsResplit' = 'true' AS resplit
      FROM assets a WHERE a.workspace_id=$1 AND a.source_kind='discussion' AND a.confidentiality='public'
        AND ($3::text IS NULL OR a.id=$3)
        AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
        AND coalesce(a.metadata->'discussion'->>'isDM','false') <> 'true'
        AND coalesce(a.metadata->'discussion'->>'archivedBySelfHeal','false') <> 'true'
        AND coalesce(a.metadata->'qualityReview'->>'archivedBySelfHeal','false') <> 'true'
        AND ($2::uuid IS NULL OR coalesce(a.metadata->'discussion'->>'scopeId', a.metadata->>'scopeId')=($2::uuid)::text)
      ORDER BY a.id`, [workspaceId, scopeId, discussionId ?? null]);
    for (const row of discussions.rows) {
      const data = row.discussion ?? {};
      const score5 = typeof row.review_score === 'number' && !row.resplit ? row.review_score
        : typeof data.score5 === 'number' ? data.score5
        : typeof data.signalScore === 'number' && data.signalScore >= 0 && data.signalScore <= 1 ? data.signalScore * 5 : undefined;
      const summary = typeof data.summary === 'string' ? data.summary : '';
      // A queued re-split re-evaluates source text against confirmed names and aliases.
      const explicit = !row.resplit && Array.isArray(data.subjects) ? data.subjects.filter((s: unknown) => typeof s === 'string') : [];
      candidates.push({ kind: 'discussion', id: row.id, title: row.title, summary, score5,
        signalTier: row.signal_tier ?? undefined, pinned: row.pinned, at: typeof data.date === 'string' ? data.date : null, ...resolve(explicit, [row.title, summary].join('\n')) });
    }
  }
  for (const signalType of signalTypes) candidates.push(...await loadSignalCandidates(db, workspaceId, scopeId, signalType, resolve, columns[SIGNAL_SOURCE[signalType].table]));
  const visible = candidates.filter(node => {
    if (options.meetingIds && (node.kind === 'meeting_signal' || node.kind === 'meeting_question')
      && (!node.meetingId || !options.meetingIds.has(node.meetingId))) return false;
    if (!context || !node.meetingId) return true;
    const projects = context.projects.get(node.meetingId);
    if (!projects) return false;
    if (automation?.growth) node.ingestedAt = context.arrivals?.get(node.meetingId);
    const type = node.kind === 'meeting_question' ? 'question' : node.kind === 'meeting_signal' ? node.signalType : null;
    if (automation?.growth && type) Object.assign(node, context.evidence.get([node.meetingId,type,node.id].join(':')));
    if (node.projectConflict) return true;
    if (projects.length === 1 && !node.project) {
      node.project = 'pending:' + normalize(projects[0]);
      node.projectName = projects[0];
    } else if (projects.length > 1 && !node.project) node.projectConflict = true;
    return true;
  });
  const { kept, excluded } = gateSignals(visible, enabled);
  return { rules, profiles, subjectOrigins, availability, growth: automation?.growth === true, candidates: kept, gate: { enabled, kept: kept.length, excluded, signalTypes } };
}

export function previewRouting(rules: ConfirmedRoute[], candidates: RoutingCandidate[], changed = planSubjectRoutes(rules, candidates).changed) {
  const lines = changed.flatMap(subject => subject.lines);
  const matched = new Set(lines.flatMap(line => line.nodes.map(node => JSON.stringify([node.kind, node.id]))));
  // 每种信号类型各自的漏斗：examined → withSubject → matched，便于逐类决定是否打开。
  const bySignalType: Record<string, { examined: number; withSubject: number; matched: number }> = {};
  for (const node of candidates) {
    if (node.kind !== 'meeting_signal') continue;
    const bucket = (bySignalType[node.signalType] ??= { examined: 0, withSubject: 0, matched: 0 });
    bucket.examined++;
    if (node.subjects.length > 0) bucket.withSubject++;
    if (matched.has(JSON.stringify([node.kind, node.id]))) bucket.matched++;
  }
  return {
    rules: rules.length, subjects: changed.length, examined: candidates.length, withSubject: candidates.filter(n => n.subjects.length > 0).length,
    matched: matched.size,
    unmatched: candidates.length - matched.size, lines: lines.length, memberships: lines.reduce((n, line) => n + line.nodes.length, 0),
    bySignalType,
  };
}

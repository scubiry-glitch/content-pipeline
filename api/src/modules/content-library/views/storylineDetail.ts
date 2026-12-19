import { readEvolution, type EvolutionOptions } from './storylineEvolution.js';
import { documentParties } from './documentParties.js';
import { sourceKey } from '../storylines/aggregation.js';
import { inferLineCausality, classifyDomain } from '../storylines/causality.js';
import { editorialReady, readConfirmedGoal } from '../storylines/editorial.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { lineSummary, type KnowledgeProjection, type KnowledgeLine, type KnowledgeNode } from './projection.js';
import { memberScopeIndex, type MemberScopeInput, type MemberScopeRef } from './memberScopes.js';
import { loadMemberOwners } from './memberOwners.js';
import { isAssetKind } from '../storylines/signals.js';
import { narrateSteps } from './storylineStages.js';

const fields = ['who', 'what', 'when', 'where', 'why', 'how', 'howMuch'] as const;
function text(v: unknown) {
  return typeof v === 'string' ? v.trim() : '';
}
function object(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function strings(v: unknown, key: string) {
  return Array.isArray(v) ? v.map((item) => text(item) || text(object(item)[key])).filter(Boolean) : [];
}
export function nodeAnalysis(id: string, raw: unknown) {
  const e = object(raw),
    five = object(e.fiveW2H),
    map = object(e.consensusMap),
    claims = object(e.factCheck).claims;
  const values = fields.map((k) => [k, text(five[k]) || text(object(five[k]).value)]);
  return {
    id,
    fiveW2H: Object.fromEntries(values.filter(([, value]) => value)),
    consensus: strings(map.consensus, 'point'),
    divergence: strings(map.divergence, 'topic'),
    tensions: strings(map.tensions, 'topic'),
    claims: Array.isArray(claims)
      ? claims
          .map(object)
          .filter((c) => text(c.claim))
          .map((c) => ({
            claim: text(c.claim),
            status: text(c.status) || 'unverified',
            evidence: text(c.evidence),
          }))
      : [],
  };
}
function date(at: string | null) {
  const ms = Date.parse(at ?? '');
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
function brief(n: KnowledgeNode, p?: KnowledgeProjection) {
  const hintKind = n.kind === 'meeting_question' ? 'question' : n.signalType;
  const turn = hintKind ? p?.issueHints.get(hintKind + ':' + n.id)?.signalTurn : undefined;
  return {
    key: sourceKey(n),
    kind: n.kind,
    id: n.id,
    title: n.title,
    at: date(n.at),
    signalTier: n.signalTier,
    pinned: n.pinned,
    signalType: n.signalType,
    ...(n.meetingId ? { meetingId: n.meetingId } : {}),
    ...(typeof turn === 'number' && turn > 0 ? { turn } : {}),
  };
}
/**
 * 成员 → 会议分组 scope（mn_scopes，只含项目 / 相关方；旧主题容器由 memberScopeIndex 排除）。表未就绪时返回空索引，线详情照常返回。
 * 一律按文本比较 id，避免资产 metadata 里混入非 uuid 值时整条查询报错。
 */
async function loadMemberScopes(
  db: StorylineQueryClient,
  ws: string,
  members: ReadonlyArray<MemberScopeInput>,
): Promise<Map<string, MemberScopeRef>> {
  const ready = (
    await db.query(
      "SELECT to_regclass('v_question_ledger') IS NOT NULL AS ledger, to_regclass('mn_scopes') IS NOT NULL AS scopes",
    )
  ).rows[0];
  if (!ready?.ledger || !ready?.scopes) return new Map();
  const questionIds = members.filter((m) => m.kind === 'meeting_question').map((m) => m.id);
  const assetIds = members.filter((m) => isAssetKind(m.kind)).map((m) => m.id);
  const questions = questionIds.length
    ? (
        await db.query(
          `SELECT q.id::text AS id, q.scope_ids FROM v_question_ledger q
            WHERE q.workspace_id=$1 AND q.id::text=ANY($2::text[])`,
          [ws, questionIds],
        )
      ).rows
    : [];
  const assets = assetIds.length
    ? (
        await db.query(
          `SELECT a.id, coalesce(a.metadata->'discussion'->>'scopeId', a.metadata->>'scopeId') AS scope_id
            FROM assets a WHERE a.workspace_id=$1 AND a.id=ANY($2::text[])`,
          [ws, assetIds],
        )
      ).rows
    : [];
  const scopeIds = [
    ...new Set(
      [
        ...questions.flatMap((r) => (Array.isArray(r.scope_ids) ? r.scope_ids : [])),
        ...assets.map((r) => r.scope_id),
      ].filter((v) => typeof v === 'string' && v),
    ),
  ];
  const scopes = scopeIds.length
    ? (await db.query(`SELECT id::text AS id, name, kind FROM mn_scopes WHERE workspace_id=$1 AND id::text=ANY($2::text[])`, [ws, scopeIds])).rows
    : [];
  return memberScopeIndex(members, { questions, assets, scopes });
}

/** 会议问题的分类（战略 / 运营 / 治理 / 分析）与状态：泳道按分类分道、圆点按状态区分。视图未就绪时返回空表。 */
export interface QuestionFacet {
  questionCategory: string | null;
  questionStatus: string | null;
}
async function loadQuestionFacets(
  db: StorylineQueryClient,
  ws: string,
  members: ReadonlyArray<{ kind: string; id: string }>,
): Promise<Map<string, QuestionFacet>> {
  const ids = members.filter((m) => m.kind === 'meeting_question').map((m) => m.id);
  if (!ids.length) return new Map();
  const ready = (await db.query("SELECT to_regclass('v_question_ledger') IS NOT NULL AS ledger")).rows[0];
  if (!ready?.ledger) return new Map();
  const rows = (
    await db.query(
      `SELECT q.id::text AS id, q.category, q.status FROM v_question_ledger q
        WHERE q.workspace_id=$1 AND q.id::text=ANY($2::text[])`,
      [ws, ids],
    )
  ).rows;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return new Map(rows.map((r) => [String(r.id), { questionCategory: str(r.category), questionStatus: str(r.status) }]));
}

// Candidate lines share the same key and detail when promoted. Repetition alone
// does not put a phrase in the main directory. Preserve search and deep links.
function isCandidate(p: KnowledgeProjection, line: KnowledgeLine) {
  if (!line.key.startsWith('auto:') || line.decisionLinks?.length) return false;
  const days = new Set<string>(), work = new Set<string>();
  let decision = false;
  for (const member of line.members) {
    const node = p.nodeByKey.get(sourceKey(member));
    if (!node?.meetingId || !node.at) continue;
    const day = node.at.slice(0, 10);
    days.add(day);
    if (node.signalType === 'decision' || node.signalType === 'commitment') {
      decision = true;
      work.add(day);
    } else if (node.kind === 'meeting_question') work.add(day);
  }
  return days.size < 3 || work.size < 2 || !decision;
}

export function storyCards(p: KnowledgeProjection) {
  const topics = new Map(p.topics.map((t) => [t.id, t.label])),
    subjects = new Map(p.subjects.map((s) => [s.id, s.name]));
  return p.lines.map((l) => {
    const dates = l.members.flatMap((m) => date(p.nodeByKey.get(sourceKey(m))!.at) ?? []).sort();
    // 看板二级目录：线（或其成员来源）只落在一个路由分组时才带出，供左栏索引分组
    const groups = lineRouteValues(l, p.routeGroups);
    return {
      ...lineSummary(l),
      ...(isCandidate(p, l) ? { candidate: true } : {}),
      topicLabel: topics.get(l.topicId ?? '') ?? null,
      subjectNames: l.subjectIds.map((id) => subjects.get(id) ?? id),
      lastAt: dates.at(-1) ?? null,
      conceptGroup: groups.length === 1 ? groups[0] : null,
    };
  });
}
export function storyStream(
  p: KnowledgeProjection,
  q: { q?: string; tier?: string; limit: number; offset: number },
) {
  const labels = new Map(p.lines.map((l) => [l.key, l.label]));
  const search = q.q?.toLocaleLowerCase();
  const events = p.nodes
    .map((n) => ({ ...brief(n), lines: n.lineKeys.map((key) => ({ key, label: labels.get(key)! })) }))
    .filter(
      (e) =>
        (!q.tier || (e.signalTier === 'medium' ? 'mid' : e.signalTier) === q.tier) &&
        (!search ||
          [e.title, ...e.lines.map((l) => l.label)].some((s) => s.toLocaleLowerCase().includes(search))),
    );
  events.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || a.key.localeCompare(b.key));
  const items = events.slice(q.offset, q.offset + q.limit);
  return { data: { items, total: events.length, limit: q.limit, offset: q.offset }, meta: p.meta(items) };
}
export function lineRouteValues(line: KnowledgeLine, values: Map<string, string>) {
  return [...new Set([line.key, ...line.members.flatMap(m => m.origins)].flatMap(key => values.get(key) ?? []))];
}
export function suggestedLineGoal(line: KnowledgeLine, p: KnowledgeProjection) {
  const goals = lineRouteValues(line, p.routeGoals);
  return goals.length === 1 ? goals[0] : '';
}
export async function storylineGoal(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  line: KnowledgeLine,
) {
  const editable = await editorialReady(db);
  const confirmed = editable ? await readConfirmedGoal(db, ws, scope, line.key) : undefined;
  const goal = {
    text: confirmed?.text ?? suggestedLineGoal(line, p),
    confirmed: !!confirmed,
    revision: confirmed?.revision ?? 0,
    confirmedAt: confirmed?.confirmedAt ?? null,
  };
  return { editable, goal };
}
export async function storylineDetail(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  line: KnowledgeLine,
  options?: EvolutionOptions,
) {
  const base = line.members.map((m) => ({
    ...brief(p.nodeByKey.get(sourceKey(m))!, p),
    origins: m.origins,
    memberIds: m.memberIds,
  }));
  const scopeIndex = await loadMemberScopes(
    db,
    ws,
    base.map((m) => ({ kind: m.kind, id: m.id, scopeIds: p.nodeByKey.get(m.key)?.scopeIds })),
  );
  // 责任人（会议问题的责任人、会议承诺的承诺人）：线泳道「责任人」维度读 ownerName
  const ownerIndex = await loadMemberOwners(
    db,
    ws,
    base.map((m) => ({ kind: m.kind, id: m.id, signalType: m.signalType })),
  );
  // 会议问题的分类与状态：线泳道「证据类型」维度按分类细分问题，圆点按状态画空心 / 实心
  const facets = await loadQuestionFacets(db, ws, base);
  const parties = await documentParties(db, ws, base.filter(m => m.kind === 'document').map(m => m.id));
  const members = base.map((m) => {
    const scope = scopeIndex.get(m.key);
    const owner = ownerIndex.get(m.key);
    const facet = m.kind === 'meeting_question' ? facets.get(m.id) : undefined;
    return { ...m, ...(m.kind === 'document' && parties.has(m.id) ? { parties: parties.get(m.id) } : {}), ...(scope ?? {}), ...(owner ?? {}), ...(facet ?? {}) };
  });
  const own = new Set(members.map((m) => m.key));
  const { editable, goal } = await storylineGoal(db, ws, scope, p, line);
  const causality = inferLineCausality(
    members.map((m) => ({
      id: m.key,
      sourceId: m.id,
      role: m.kind === 'meeting_question' ? 'question' : 'evidence',
      at: m.at,
    })),
    // 新阅读器使用有证据的业务关系，不构造相邻两组成员的笛卡尔积。兼容旧客户端。
    undefined, !!options,
  );
  // 确定性阶段叙事：每个阶段取首要成员标题命名，总结=构成+到下一阶段的间隔（零成本，详见 storylineStages.ts）。
  const stageDrafts = narrateSteps(causality.steps, causality.undated.length, (key) => {
    const m = members.find((x) => x.key === key);
    return m ? { kind: m.kind, title: m.title } : undefined;
  });
  const evolution = options
    ? await readEvolution(db, ws, scope, p, line, members, causality.steps, options)
    : undefined;
  const causalSteps = causality.steps.map((s, i) => ({ ...s, ...stageDrafts[i] }));
  const peers = p.lines.filter(
    (l) => l.subjectIds.some((id) => line.subjectIds.includes(id)) || l.key === line.key,
  );
  const domain = classifyDomain(
    peers.map((l) => {
      const dates = l.members.flatMap((m) => date(p.nodeByKey.get(sourceKey(m))!.at) ?? []).sort();
      return {
        id: l.key,
        label: l.label,
        span: dates.length ? { start: dates[0], end: dates[dates.length - 1] } : null,
      };
    }),
  );
  const labels = new Map(peers.map((l) => [l.key, l.label]));
  const handoffs = domain.handoffs
    .filter((e) => e.from === line.key || e.to === line.key)
    .map((e) => ({
      ...e,
      fromLabel: labels.get(e.from)!,
      toLabel: labels.get(e.to)!,
      basis: 'temporal' as const,
    }));
  const documents = new Map(
    members
      .filter((n) => n.kind === 'document')
      .map((n) => [
        n.id,
        { id: n.id, title: n.title, relation: 'member', lineKey: line.key, lineLabel: line.label },
      ]),
  );
  const relatedLines: { key: string; label: string; shared: number }[] = [];
  for (const peer of p.lines) {
    if (peer.key === line.key) continue;
    const shared = peer.members.filter((m) => own.has(sourceKey(m))).length;
    if (shared) relatedLines.push({ key: peer.key, label: peer.label, shared });
    if (!shared && (!line.topicId || peer.topicId !== line.topicId)) continue;
    for (const m of peer.members)
      if (m.kind === 'document') {
        const prior = documents.get(m.id);
        if (!prior || (shared && prior.relation === 'topic'))
          documents.set(m.id, {
            id: m.id,
            title: p.nodeByKey.get(sourceKey(m))!.title,
            relation: shared ? 'shared' : 'topic',
            lineKey: peer.key,
            lineLabel: peer.label,
          });
      }
  }
  const ids = members.filter((n) => n.kind === 'document').map((n) => n.id);
  const rows = ids.length
    ? (
        await db.query(
          `SELECT a.id,a.metadata->'archive'->'enrichment' AS enrichment FROM assets a
    JOIN content_document_candidates c ON (c.workspace_id,c.asset_id)=(a.workspace_id,a.id)
    WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND c.facts_state='cited' AND a.confidentiality='public'
    AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE ORDER BY a.id`,
          [ws, ids],
        )
      ).rows
    : [];
  const cites = rows
    .map((r) => nodeAnalysis(r.id, r.enrichment))
    .filter(
      (r) =>
        Object.keys(r.fiveW2H).length ||
        r.consensus.length ||
        r.divergence.length ||
        r.tensions.length ||
        r.claims.length,
    );
  return {
    data: {
      ...lineSummary(line),
      members,
      goal,
      editable,
      analysis: cites,
      causality: { ...causality, steps: causalSteps, evolution },
      handoffs,
      relatedLines,
      documents: [...documents.values()],
      topicLabel: p.topics.find((t) => t.id === line.topicId)?.label ?? null,
      subjectNames: p.subjects.filter((s) => line.subjectIds.includes(s.id)).map((s) => s.name),
    },
    meta: p.meta(line.members),
  };
}

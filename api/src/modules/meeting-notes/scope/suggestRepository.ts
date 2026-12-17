import {visibleAsset,visibleMeeting,visibleSuggestion,visibleSources} from './visibility.js';
// ADR-006 阶段 2b：分组建议的数据库读写。只建议，人确认后才绑定；驳回的不再出现。
import {
  buildSuggestContext,
  pickSuggestions,
  scoreMeeting,
  type MeetingText,
  type Reason,
  type SuggestInputs,
  type SuggestKind,
} from './suggestScorer.js';

export interface SuggestDb {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

/** 知识库投影（只用到线标签与会议问题成员）；由调用方注入，避免本模块直接依赖知识库内部 */
export type LineLoader = (
  db: SuggestDb,
  ws: string,
) => Promise<{ lines: { label: string; members: { kind: string; id: string }[] }[] }>;

export type SuggestSource = 'nightly' | 'meeting' | 'manual';
const KINDS: SuggestKind[] = ['project', 'client'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BODY_CHARS = 16384;
/** 低于此分不出建议（2026-12-10 Default 回放：项目前三命中不变，相关方 65%→60%，建议条数少约四分之一） */
export const MIN_SUGGEST_SCORE = 0.25;

const usableAlias = (alias: string, name: string) => alias.length >= 2 && alias !== name && !/^(s-|-)/.test(alias);

export async function loadSuggestInputs(db: SuggestDb, ws: string, loadLines: LineLoader): Promise<SuggestInputs> {
  const scopes = await db.query(
    `SELECT s.id::text AS id, s.kind, s.name,
            COALESCE(array_agg(DISTINCT a.alias) FILTER (WHERE a.alias IS NOT NULL), '{}') AS aliases
       FROM mn_scopes s
       LEFT JOIN kernel_registry_entries r
              ON r.workspace_id = s.workspace_id AND r.kind = 'scope' AND r.external_key = 'mn_scope:' || s.id::text
       LEFT JOIN kernel_registry_aliases a ON a.entry_id = r.id AND a.workspace_id=$1
      WHERE s.workspace_id = $1 AND s.kind IN ('project','client') AND s.status = 'active'
      GROUP BY s.id ORDER BY s.name,s.id`,
    [ws],
  );
  const bindings = await db.query(
    `SELECT m.meeting_id::text AS meeting_id, m.scope_id::text AS scope_id
       FROM mn_scope_members m JOIN mn_scopes s ON s.id = m.scope_id
      WHERE s.workspace_id = $1 AND m.workspace_id=$1 AND ${visibleMeeting('m.meeting_id')} AND s.kind IN ('project','client')`,
    [ws],
  );
  const participants = await db.query(
    `SELECT DISTINCT p.meeting_id, p.confirmed_person_id::text AS person_id, pe.canonical_name AS name
       FROM mn_meeting_participants p
       JOIN v_mn_meeting v ON v.id = p.meeting_id
       LEFT JOIN mn_people pe ON pe.id = p.confirmed_person_id AND pe.workspace_id=$1
      WHERE v.workspace_id = $1 AND pe.id IS NOT NULL AND p.confirmed_person_id IS NOT NULL AND ${visibleMeeting('p.meeting_id')}`,
    [ws],
  );
  const questions = await db.query(
    `SELECT id::text AS id, first_meeting::text AS meeting_id FROM v_question_ledger
      WHERE workspace_id = $1 AND first_meeting IS NOT NULL AND ${visibleMeeting('first_meeting')}`,
    [ws],
  );
  const questionMeeting = new Map<string, string>(questions.rows.map((q) => [q.id, q.meeting_id]));
  const { lines } = await loadLines(db, ws);
  const personNames: Record<string, string> = {};
  for (const p of participants.rows) if (p.name) personNames[p.person_id] = p.name;
  return {
    scopes: scopes.rows.map((s) => ({
      id: s.id,
      kind: s.kind,
      name: s.name,
      names: [s.name, ...(s.aliases as string[]).filter((a) => usableAlias(a, s.name))],
    })),
    bindings: bindings.rows.map((b) => ({ meetingId: b.meeting_id, scopeId: b.scope_id })),
    participants: participants.rows.map((p) => ({ meetingId: p.meeting_id, personId: p.person_id })),
    personNames,
    lines: lines.map((l) => ({
      label: l.label,
      meetingIds: l.members
        .filter((m) => m.kind === 'meeting_question')
        .map((m) => questionMeeting.get(m.id))
        .filter((x): x is string => Boolean(x)),
    })),
  };
}

export async function loadMeetingTexts(db: SuggestDb, ws: string, meetingIds: string[] | null): Promise<MeetingText[]> {
  const r = await db.query(
    `SELECT v.id, COALESCE(v.title, '') AS title, left(coalesce(a.content, ''), ${BODY_CHARS}) AS body
       FROM v_mn_meeting v JOIN assets a ON a.id = v.id AND a.workspace_id=$1 AND ${visibleAsset('a')}
      WHERE v.workspace_id = $1${meetingIds ? ' AND v.id = ANY($2::text[])' : ''}
      ORDER BY v.meeting_date DESC NULLS LAST, v.id`,
    meetingIds ? [ws, meetingIds] : [ws],
  );
  return r.rows.filter((m) => UUID_RE.test(m.id));
}

export interface SuggestionRow {
  name?: string;
  meetingId: string;
  scopeId: string;
  kind: SuggestKind;
  rank: number;
  score: number;
  lead: number | null;
  reasons: Reason[];
}

export interface RefreshOptions {
  source: SuggestSource;
  apply: boolean;
  loadLines: LineLoader;
  /** 只刷新这些会议；缺省为工作区全部会议 */
  meetingIds?: string[];
  now?: Date;
}

/** 重算建议：只给缺少该类分组的会议出建议，排除已绑定、已采纳或驳回过的分组；人工决定过的行不动 */
export async function refreshScopeSuggestions(db: SuggestDb, ws: string, opts: RefreshOptions) {
  const ready = Boolean((await db.query("SELECT to_regclass('mn_scope_suggestions') IS NOT NULL AS ready")).rows[0]?.ready);
  if (opts.apply && !ready) throw new Error('分组建议表不存在：迁移 050-scope-suggestions.sql 未执行');
  const ctx = buildSuggestContext(await loadSuggestInputs(db, ws, opts.loadLines));
  const meetings = await loadMeetingTexts(db, ws, opts.meetingIds ?? null);
  const decidedRows = ready
    ? await db.query(
        `SELECT meeting_id::text AS meeting_id, scope_id::text AS scope_id FROM mn_scope_suggestions
          WHERE workspace_id = $1 AND state <> 'pending'
          UNION SELECT meeting_id::text,scope_id::text FROM mn_scope_tag_events e
          WHERE workspace_id=$1 AND event='excluded' AND NOT EXISTS (SELECT FROM mn_scope_tag_events x
          WHERE x.workspace_id=$1 AND x.meeting_id=e.meeting_id AND x.scope_id=e.scope_id AND x.id>e.id)`,
        [ws],
      )
    : { rows: [] };
  const decided = new Map<string, Set<string>>();
  for (const d of decidedRows.rows) (decided.get(d.meeting_id) ?? decided.set(d.meeting_id, new Set()).get(d.meeting_id)!).add(d.scope_id);

  const rows: SuggestionRow[] = [];
  let considered = 0;
  let suggested = 0;
  for (const m of meetings) {
    const bound = ctx.bindings.get(m.id) ?? new Set<string>();
    const boundKinds = new Set([...bound].map((sid) => ctx.scopeById.get(sid)?.kind));
    const missing = KINDS.filter((k) => !boundKinds.has(k));
    if (!missing.length) continue;
    considered += 1;
    const exclude = new Set([...bound, ...(decided.get(m.id) ?? [])]);
    const scores = scoreMeeting(ctx, m);
    const picks = missing.flatMap((kind) => pickSuggestions(scores, kind, { exclude, minScore: MIN_SUGGEST_SCORE }));
    if (picks.length) suggested += 1;
    for (const p of picks)
      rows.push({ name: ctx.scopeById.get(p.scopeId)?.name, meetingId: m.id, scopeId: p.scopeId, kind: p.kind, rank: p.rank, score: p.score, lead: p.lead, reasons: p.reasons });
  }

  let written = 0;
  let removed = 0;
  if (opts.apply && meetings.length) {
    const json = JSON.stringify(
      rows.map((r) => ({
        meeting_id: r.meetingId, scope_id: r.scopeId, scope_kind: r.kind, rank: r.rank,
        score: r.score, lead: r.lead, reasons: r.reasons,
      })),
    );
    const del = await db.query(
      `DELETE FROM mn_scope_suggestions g
        WHERE g.workspace_id = $1 AND g.state = 'pending' AND g.meeting_id::text = ANY($2::text[])
          AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS n(meeting_id text, scope_id text)
                           WHERE n.meeting_id = g.meeting_id::text AND n.scope_id = g.scope_id::text)`,
      [ws, meetings.map((m) => m.id), json],
    );
    removed = del.rowCount ?? 0;
    if (rows.length) {
      const ins = await db.query(
        `INSERT INTO mn_scope_suggestions
           (workspace_id, meeting_id, scope_id, scope_kind, rank, score, lead, reasons, state, source, created_at, updated_at)
         SELECT $1, n.meeting_id::uuid, n.scope_id::uuid, n.scope_kind, n.rank, n.score, n.lead, n.reasons, 'pending', $3, $4, $4
           FROM jsonb_to_recordset($2::jsonb)
             AS n(meeting_id text, scope_id text, scope_kind text, rank int, score float8, lead float8, reasons jsonb)
         ON CONFLICT (workspace_id, meeting_id, scope_id) DO UPDATE
           SET rank = EXCLUDED.rank, score = EXCLUDED.score, lead = EXCLUDED.lead, reasons = EXCLUDED.reasons,
               source = EXCLUDED.source, updated_at = EXCLUDED.updated_at
         WHERE mn_scope_suggestions.state = 'pending' AND
          (mn_scope_suggestions.rank,mn_scope_suggestions.score,mn_scope_suggestions.lead,mn_scope_suggestions.reasons)
          IS DISTINCT FROM (EXCLUDED.rank,EXCLUDED.score,EXCLUDED.lead,EXCLUDED.reasons)`,
        [ws, json, opts.source, opts.now ?? new Date()],
      );
      written = ins.rowCount ?? rows.length;
    }
  }
  return { meetings: considered, suggested, written, removed, rows };
}

export interface ListFilters {
  state: 'pending' | 'accepted' | 'rejected';
  kind?: SuggestKind;
  meetingId?: string;
  limit: number;
  offset: number;
}

export async function listScopeSuggestions(db: SuggestDb, ws: string, f: ListFilters) {
  const params: unknown[] = [ws, f.state];
  let where = `g.workspace_id = $1 AND g.state = $2 AND ${visibleSuggestion}`;
  if (f.kind) where += ` AND g.scope_kind = $${params.push(f.kind)}`;
  if (f.meetingId) where += ` AND g.meeting_id = $${params.push(f.meetingId)}::uuid`;
  const total = await db.query(`SELECT count(DISTINCT g.meeting_id)::int AS meetings, count(*)::int AS suggestions FROM mn_scope_suggestions g WHERE ${where}`, params);
  const limit = params.push(f.limit);
  const offset = params.push(f.offset);
  const items = await db.query(
    `SELECT g.id::text AS id, g.meeting_id::text AS "meetingId", v.title AS "meetingTitle", v.meeting_date AS "meetingDate",
            g.scope_id::text AS "scopeId", s.name AS "scopeName", g.scope_kind AS kind, p.name AS "parentName",
            g.rank, g.score, g.lead, COALESCE((SELECT jsonb_agg(jsonb_build_object('signal',r->>'signal','weight',r->'weight','text',CASE r->>'signal'
              WHEN 'mention' THEN '标题或正文提及' WHEN 'people' THEN '共同参会人' ELSE '同一故事线' END)) FROM jsonb_array_elements(g.reasons) r
              WHERE r->>'signal'='mention' OR jsonb_array_length(r->'sources')>0),'[]') AS reasons, g.state, g.source, g.updated_at AS "updatedAt", g.decided_at AS "decidedAt"
       FROM mn_scope_suggestions g
       JOIN mn_scopes s ON s.id = g.scope_id AND s.workspace_id=$1
       LEFT JOIN mn_scopes p ON p.id = s.parent_scope_id AND p.workspace_id=$1
       LEFT JOIN v_mn_meeting v ON v.id = g.meeting_id::text AND v.workspace_id=$1
      WHERE ${where}
      ORDER BY v.meeting_date DESC NULLS LAST, g.meeting_id, g.scope_kind DESC, g.rank
      LIMIT $${limit} OFFSET $${offset}`,
    params,
  );
  return { meetings: total.rows[0]?.meetings ?? 0, suggestions: total.rows[0]?.suggestions ?? 0, items: items.rows };
}

export interface PendingChoice {
  id: string;
  meetingId: string;
  scopeId: string;
  kind: SuggestKind;
  rank: number;
}

/** 跨页全选只读取审核所需的标识，提交时仍逐项校验待审状态。 */
export async function pendingChoices(db: SuggestDb, ws: string, ids?: string[]): Promise<PendingChoice[]> {
  const r = await db.query(
    `SELECT id, meeting_id AS "meetingId", scope_id AS "scopeId", scope_kind AS kind, rank
       FROM mn_scope_suggestions g WHERE workspace_id = $1 AND state = 'pending' AND ${visibleSuggestion}
       ${ids ? 'AND id = ANY($2::uuid[])' : ''}
      ORDER BY meeting_id, scope_kind, rank, id`, ids ? [ws, ids] : [ws],
  );
  return r.rows;
}

export async function replacementScopes(db: SuggestDb, ws: string, kind: SuggestKind) {
  const r = await db.query(
    `SELECT s.id, s.name, p.name AS "parentName" FROM mn_scopes s
       LEFT JOIN mn_scopes p ON p.id=s.parent_scope_id AND p.workspace_id=s.workspace_id
      WHERE s.workspace_id=$1 AND s.kind=$2 AND s.status='active'
      ORDER BY p.name NULLS FIRST, s.name, s.id`, [ws, kind],
  );
  return r.rows;
}

type StatRow = { scope_kind: SuggestKind; state: string; rank: number; n: number };
export function summarizeSuggestionStats(rows: StatRow[]) {
  const out = {} as Record<SuggestKind, {
    pending: number; accepted: number; rejected: number; adoption: number | null; acceptedByRank: Record<1 | 2 | 3, number>;
  }>;
  for (const kind of KINDS) {
    const mine = rows.filter((r) => r.scope_kind === kind);
    const sum = (state: string) => mine.filter((r) => r.state === state).reduce((a, r) => a + r.n, 0);
    const accepted = sum('accepted');
    const rejected = sum('rejected');
    const byRank = (rank: number) => mine.filter((r) => r.state === 'accepted' && r.rank === rank).reduce((a, r) => a + r.n, 0);
    out[kind] = {
      pending: sum('pending'),
      accepted,
      rejected,
      adoption: accepted + rejected ? accepted / (accepted + rejected) : null,
      acceptedByRank: { 1: byRank(1), 2: byRank(2), 3: byRank(3) },
    };
  }
  return out;
}

export async function scopeSuggestionStats(db: SuggestDb, ws: string) {
  const r = await db.query(
    `SELECT scope_kind, state, rank, count(*)::int AS n FROM mn_scope_suggestions g
      WHERE workspace_id = $1 AND ${visibleSuggestion} GROUP BY 1, 2, 3`,
    [ws],
  );
  return summarizeSuggestionStats(r.rows);
}

export class SuggestionError extends Error {
  constructor(public code: 'NOT_FOUND' | 'NOT_PENDING' | 'SCOPE_ARCHIVED' | 'INVALID_TARGET' | 'PROJECT_CONFLICT', message: string) {
    super(message);
  }
}

async function findSuggestion(db: SuggestDb, ws: string, id: string) {
  // 同一会议的确认、替换串行执行；本函数由调用方的工作区事务调用。
  await db.query(
    'SELECT pg_advisory_xact_lock(hashtextextended(meeting_id::text, 0)) FROM mn_scope_suggestions WHERE id=$1 AND workspace_id=$2',
    [id, ws],
  );
  const r = await db.query(
    `SELECT g.id::text AS id, g.meeting_id::text AS meeting_id, g.scope_id::text AS scope_id, g.scope_kind, g.state,
            s.status AS scope_status
       FROM mn_scope_suggestions g JOIN mn_scopes s ON s.id=g.scope_id AND s.workspace_id=g.workspace_id
       JOIN v_mn_meeting v ON v.id=g.meeting_id::text AND v.workspace_id=g.workspace_id
      WHERE g.id = $1 AND g.workspace_id = $2 AND ${visibleMeeting('g.meeting_id','$2')} AND ${visibleSources} AND s.kind=g.scope_kind FOR UPDATE OF g`,
    [id, ws],
  );
  const row = r.rows[0];
  if (!row) throw new SuggestionError('NOT_FOUND', '建议不存在');
  if (row.state !== 'pending') throw new SuggestionError('NOT_PENDING', '建议已处理过');
  return row as { id: string; meeting_id: string; scope_id: string; scope_kind: SuggestKind; scope_status: string };
}

async function markDecided(db: SuggestDb, ws: string, id: string, state: 'accepted' | 'rejected', userId: string | null) {
  const r = await db.query(
    `UPDATE mn_scope_suggestions g SET state = $3, decided_at = now(), decided_by = $4, updated_at = now()
      WHERE id = $1 AND workspace_id = $2 AND state = 'pending' AND ${visibleSuggestion}
      RETURNING id::text AS id, meeting_id::text AS "meetingId", scope_id::text AS "scopeId", scope_kind AS kind, state`,
    [id, ws, state, userId],
  );
  if (!r.rows[0]) throw new SuggestionError('NOT_PENDING', '建议已处理过');
  return r.rows[0];
}

export interface ScopeBinder {
  bindMeeting(scopeId: string, meetingId: string, opts: { workspaceId: string; boundBy?: string; reason?: string }): Promise<void>;
}

export async function clearPendingProjects(db: SuggestDb, ws: string, meetingId: string) {
  await db.query(
    `DELETE FROM mn_scope_suggestions WHERE workspace_id=$1 AND meeting_id=$2 AND scope_kind='project' AND state='pending'`,
    [ws, meetingId],
  );
}

export async function replaceScopeSuggestion(
  db: SuggestDb, scopes: ScopeBinder, ws: string, id: string, userId: string | null, targetId: string,
) {
  const s = await findSuggestion(db, ws, id);
  const target = await db.query(
    "SELECT id FROM mn_scopes WHERE id=$1 AND workspace_id=$2 AND kind=$3 AND status='active' FOR NO KEY UPDATE",
    [targetId, ws, s.scope_kind],
  );
  if (!target.rows.length || targetId === s.scope_id)
    throw new SuggestionError('INVALID_TARGET', '请选择当前工作区里另一个同类型的有效分组');

  await scopes.bindMeeting(targetId, s.meeting_id, { workspaceId: ws, boundBy: userId ?? undefined, reason: 'suggestion-replaced:' + id });
  await markDecided(db, ws, id, 'rejected', userId);
  // 用户选到另一条待审建议的目标时，该条建议也已得到人工确认。
  await db.query(
    `UPDATE mn_scope_suggestions SET state='accepted', decided_at=now(), decided_by=$4, updated_at=now()
      WHERE workspace_id=$1 AND meeting_id=$2 AND scope_id=$3 AND state='pending'`,
    [ws, s.meeting_id, targetId, userId],
  );
  if (s.scope_kind === 'project') await clearPendingProjects(db, ws, s.meeting_id);
  return { id, meetingId: s.meeting_id, scopeId: targetId };
}

/** 采纳：按分组服务的规则绑定（项目替换、相关方追加）→ 记为已采纳 → 项目类清掉同场其他待定项目建议 */
export async function acceptScopeSuggestion(db: SuggestDb, scopes: ScopeBinder, ws: string, id: string, userId: string | null) {
  const s = await findSuggestion(db, ws, id);
  if (s.scope_status !== 'active') throw new SuggestionError('SCOPE_ARCHIVED', '分组已归档');
  await scopes.bindMeeting(s.scope_id, s.meeting_id, { workspaceId: ws, boundBy: userId ?? undefined, reason: 'suggestion-accepted' });
  const row = await markDecided(db, ws, id, 'accepted', userId);
  if (s.scope_kind === 'project') await clearPendingProjects(db, ws, s.meeting_id);
  return row;
}

export async function rejectScopeSuggestion(db: SuggestDb, ws: string, id: string, userId: string | null) {
  return markDecided(db, ws, id, 'rejected', userId);
}

export async function decideSuggestionBatch(
  db: SuggestDb, scopes: ScopeBinder, ws: string, ids: string[], action: 'accept' | 'reject', userId: string | null,
) {
  if (action === 'reject') {
    const result = await db.query(
      `UPDATE mn_scope_suggestions g SET state='rejected', decided_at=now(), decided_by=$3, updated_at=now()
        WHERE workspace_id=$1 AND id = ANY($2::uuid[]) AND state='pending' AND ${visibleSuggestion} RETURNING id`, [ws, ids, userId],
    );
    return { processed: result.rows.length, skipped: ids.length - result.rows.length };
  }

  const pending = await pendingChoices(db, ws, ids);
  const projects = pending.filter(row => row.kind === 'project');
  if (new Set(projects.map(row => row.meetingId)).size !== projects.length)
    throw new SuggestionError('PROJECT_CONFLICT', '同一场会议只能采纳一个项目');
  let processed = 0;
  // pendingChoices 按会议 ID 排序，重叠批次按相同顺序加锁。
  for (const row of pending) {
    await db.query('SAVEPOINT scope_choice');
    try {
      await acceptScopeSuggestion(db, scopes, ws, row.id, userId);
      processed++;
    } catch (error) {
      if (!(error instanceof SuggestionError)) throw error;
      await db.query('ROLLBACK TO SAVEPOINT scope_choice');
    }
    await db.query('RELEASE SAVEPOINT scope_choice');
  }
  return { processed, skipped: ids.length - processed };
}

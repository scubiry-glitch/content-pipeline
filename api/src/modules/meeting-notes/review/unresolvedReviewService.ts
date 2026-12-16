// mn_unresolved_mentions 复核服务：列表（带候选 + 原文片段）/ 绑定 / 新建 / 忽略 / 驳回候选。
//
// 学习闭环：人工的每个决定都会沉淀下来，下次同名不再进队列
//   绑定   → 名字写回该人的 aliases（带来源）；仅姓称谓或与他人冲突的名字只写本场绑定
//   新建   → ensurePersonByName 建人后按绑定处理
//   忽略   → 工作区忽略名单 mn_name_ignore
//   驳回   → metadata.rejected_ids，PersonRoster 不再推荐该候选
import { normalizeName, matchKey, cleanAlias, stripHonorific } from '../parse/nameNormalize.js';
import { ensurePersonByName } from '../parse/participantExtractor.js';
import type { MeetingNotesDeps } from '../types.js';
import { backfillResolvedPerson } from '../runs/staged/stage15.js';

type Db = { query(sql: string, params?: any[]): Promise<{ rows: any[] }> };

export interface UnresolvedMentionRow {
  id: string;
  meetingId: string | null;
  meetingTitle?: string | null;
  workspaceId?: string | null;
  rawName: string;
  normalizedName: string;
  occurrences: number;
  status: string;
  resolution?: string | null;
  resolvedPersonId?: string | null;
  matchTier?: string | null;
  candidates?: Array<{ id: string; name: string; tier: string; score: number }>;
  snippet?: string | null;
  rosterReview?: { meetings: number; reason: string };
  createdAt: string;
}

export async function listUnresolvedMentions(
  db: Db,
  opts?: { status?: string; limit?: number; workspaceId?: string | null; meetingId?: string | null },
): Promise<UnresolvedMentionRow[]> {
  const status = opts?.status ?? 'pending';
  const n = Number(opts?.limit);
  const limit = Math.min(500, Math.max(1, Number.isFinite(n) ? n : 100));
  const params: Array<string | number> = [status, limit];
  const filters = ["($1 = 'all' OR m.status = $1)"];
  if (opts?.workspaceId) {
    filters.push(`m.workspace_id = $${params.push(opts.workspaceId)}::uuid`, 'NOT a.is_deleted', 'NOT a.is_hidden');
  }
  if (opts?.meetingId) filters.push(`m.meeting_id = $${params.push(opts.meetingId)}::uuid`);
  const prioritize = opts?.workspaceId && status === 'pending' ? "(m.metadata ? 'rosterReview') DESC, " : '';
  // Stored suggestions can predate a workspace move or a people merge. Only show current local identities.
  const candidates = opts?.workspaceId ? `COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', p.id, 'name', p.canonical_name,
                        'tier', c.entry->'tier', 'score', c.entry->'score') ORDER BY c.ord)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.candidates)='array' THEN m.candidates ELSE '[]' END)
           WITH ORDINALITY AS c(entry, ord)
      JOIN mn_people p ON p.workspace_id=m.workspace_id AND p.id::text=c.entry->>'id'
  ), '[]'::jsonb)` : 'm.candidates';
  const res = await db.query(
    `SELECT m.id, m.meeting_id, m.raw_name, m.normalized_name, m.occurrences, m.status, m.created_at,
            m.metadata->'rosterReview' AS roster_review, m.workspace_id, m.resolution, m.resolved_person_id, m.match_tier,
            ${candidates} AS candidates,
            COALESCE(NULLIF(trim(a.title), ''), a.metadata->>'title') AS meeting_title,
            CASE WHEN strpos(a.content, m.raw_name) > 0
                 THEN substring(a.content FROM greatest(1, strpos(a.content, m.raw_name) - 60) FOR 160)
            END AS snippet
       FROM mn_unresolved_mentions m
       LEFT JOIN assets a ON a.id::text = m.meeting_id::text AND a.workspace_id = m.workspace_id
      WHERE ${filters.join(' AND ')}
      ORDER BY ${prioritize}occurrences DESC, m.created_at ASC, m.id
      LIMIT $2`,
    params,
  );
  return (res.rows ?? []).map((r: any) => ({
    id: String(r.id),
    meetingId: r.meeting_id ?? null,
    meetingTitle: r.meeting_title ?? null,
    workspaceId: r.workspace_id ?? null,
    rawName: String(r.raw_name),
    normalizedName: String(r.normalized_name),
    occurrences: Number(r.occurrences),
    status: String(r.status),
    resolution: r.resolution ?? null,
    resolvedPersonId: r.resolved_person_id ?? null,
    matchTier: r.match_tier ?? null,
    candidates: Array.isArray(r.candidates) ? r.candidates : [],
    snippet: r.snippet ?? null,
    rosterReview: r.roster_review ? { meetings: r.roster_review.meetings, reason: r.roster_review.reason } : undefined,
    createdAt: String(r.created_at),
  }));
}

export async function resolveUnresolvedMention(db: Db, id: string, workspaceId?: string | null): Promise<boolean> {
  const r = await db.query(
    `UPDATE mn_unresolved_mentions SET status = 'resolved', resolved_at = NOW()
      WHERE id = $1 AND status = 'pending' AND ($2::uuid IS NULL OR workspace_id=$2) RETURNING id`,
    [id, workspaceId ?? null],
  );
  return (r.rows?.length ?? 0) > 0;
}

function err(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

async function loadMention(db: Db, id: string, workspaceId?: string | null) {
  const r = await db.query(
    `SELECT m.id::text, m.meeting_id::text AS meeting_id, m.raw_name, m.normalized_name,
            COALESCE(m.workspace_id::text, (SELECT a.workspace_id::text FROM assets a WHERE a.id::text = m.meeting_id::text LIMIT 1)) AS workspace_id
       FROM mn_unresolved_mentions m WHERE m.id = $1 AND m.status = 'pending'
        AND ($2::uuid IS NULL OR (m.workspace_id=$2 AND EXISTS (
          SELECT 1 FROM assets a WHERE a.id=m.meeting_id::text AND a.workspace_id=$2 AND NOT a.is_hidden AND NOT a.is_deleted)))`,
    [id, workspaceId ?? null],
  );
  const m = r.rows?.[0];
  if (!m) throw err('NOT_FOUND', `unresolved mention ${id} not found`);
  return m as { id: string; meeting_id: string | null; raw_name: string; normalized_name: string; workspace_id: string | null };
}

async function closeSameName(db: Db, m: { id: string; workspace_id: string | null; normalized_name: string }, resolution: string, personId: string | null): Promise<number> {
  if (!m.workspace_id) return 0;
  const r = await db.query(
    `UPDATE mn_unresolved_mentions
        SET status = 'resolved', resolution = $3, resolved_person_id = $4::uuid, resolved_at = NOW()
      WHERE status = 'pending' AND workspace_id = $1::uuid AND normalized_name = $2 AND id <> $5
      RETURNING id`,
    [m.workspace_id, m.normalized_name, resolution, personId, m.id],
  );
  return r.rows?.length ?? 0;
}

export interface BindResult {
  ok: true;
  personId: string;
  meetingId: string | null;
  /** 写进全局别名的名字；null 表示只写了本场绑定 */
  aliasAdded: string | null;
  scope: 'workspace' | 'meeting' | 'none';
  conflictWith?: string[];
  /** 同工作区同名、一并结案的其他待处理条数 */
  alsoResolved: number;
  /** 按 raw_name 回填 person_id 的行数（ADR-005 G1.4） */
  backfilled?: number;
}

export async function bindUnresolvedMention(
  db: Db,
  id: string,
  personId: string,
  opts: { resolution?: 'bound' | 'created'; workspaceId?: string | null } = {},
): Promise<BindResult> {
  const m = await loadMention(db, id, opts.workspaceId);
  const pr = await db.query(
    `SELECT id::text, canonical_name, aliases, workspace_id::text FROM mn_people WHERE id = $1
      AND ($2::uuid IS NULL OR workspace_id=$2)`, [personId, opts.workspaceId ?? null]);
  const person = pr.rows?.[0];
  if (!person) throw err('PERSON_NOT_FOUND', `person ${personId} not found`);
  if (m.workspace_id && person.workspace_id && m.workspace_id !== person.workspace_id) {
    throw err('WS_MISMATCH', '人物与该会议不在同一工作区');
  }
  const resolution = opts.resolution ?? 'bound';

  const alias = cleanAlias(m.normalized_name) ?? cleanAlias(m.raw_name);
  let aliasAdded: string | null = null;
  let scope: BindResult['scope'] = 'none';
  let conflictWith: string[] | undefined;

  const isCanonical = alias && matchKey(alias) === matchKey(person.canonical_name);
  const already = alias && (person.aliases ?? []).some((a: string) => matchKey(a) === matchKey(alias));
  if (alias && !isCanonical && !already) {
    const surnameOnly = stripHonorific(alias).form === 'surname';
    if (!surnameOnly && m.workspace_id) {
      const owners = await db.query(
        `SELECT id::text AS alias_owner FROM mn_people
          WHERE workspace_id = $1::uuid AND id <> $2::uuid
            AND (lower(canonical_name) = $3 OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) = $3))`,
        [m.workspace_id, personId, matchKey(alias)],
      );
      const others = (owners.rows ?? []).map((r: any) => String(r.alias_owner));
      if (others.length > 0) conflictWith = others;
    }
    if (!surnameOnly && !conflictWith && m.workspace_id) {
      await db.query(
        `UPDATE mn_people
            SET aliases = array_append(COALESCE(aliases, '{}'), $2::text),
                metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{alias_sources}',
                  COALESCE(metadata->'alias_sources', '{}'::jsonb)
                  || jsonb_build_object($2::text, jsonb_build_object('source', 'review', 'mention_id', $3::text, 'at', NOW())), true),
                updated_at = NOW()
          WHERE id = $1 AND workspace_id = $4::uuid AND NOT ($2::text = ANY(COALESCE(aliases, '{}')))`,
        [personId, alias, m.id, m.workspace_id],
      );
      aliasAdded = alias;
      scope = 'workspace';
    }
  }
  if (scope !== 'workspace' && m.meeting_id && !isCanonical && !already) {
    // 仅本场生效：称谓 / 与他人冲突的名字不升格为全局别名
    await db.query(
      `UPDATE assets
          SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{participantOverrides}',
                COALESCE(metadata->'participantOverrides', '{}'::jsonb) || jsonb_build_object($2::text, $3::text), true)
        WHERE id::text = $1 AND workspace_id = $4::uuid`,
      [m.meeting_id, normalizeName(m.raw_name) || m.normalized_name, personId, m.workspace_id],
    );
    scope = 'meeting';
  }

  await db.query(
    `UPDATE mn_unresolved_mentions
        SET status = 'resolved', resolution = '${resolution}', resolved_person_id = $2::uuid, resolved_at = NOW()
      WHERE id = $1 AND status = 'pending' AND workspace_id = $3::uuid RETURNING id`,
    [m.id, personId, m.workspace_id],
  );
  const alsoResolved = scope === 'workspace' ? await closeSameName(db, m, resolution, personId) : 0;
  // ADR-005 G1.4：staged 模式落库的「无主」行按 raw_name 回填（全局别名 → 同工作区；否则仅本场）
  let backfilled = 0;
  try {
    backfilled = await backfillResolvedPerson(db as any, {
      meetingId: scope === 'workspace' ? null : m.meeting_id,
      workspaceId: m.workspace_id,
      names: [m.raw_name, m.normalized_name],
      personId,
    });
  } catch (e) {
    console.warn('[unresolvedReview] raw_name 回填失败（迁移 041 未执行？）:', (e as Error).message);
  }
  return { ok: true, personId, meetingId: m.meeting_id, aliasAdded, scope, conflictWith, alsoResolved, backfilled };
}

/** 新建人物并绑定。canonicalName 缺省时取名字表达式里的人名部分 */
export async function createPersonFromMention(
  deps: MeetingNotesDeps,
  id: string,
  canonicalName?: string,
  workspaceId?: string | null,
): Promise<BindResult> {
  const m = await loadMention(deps.db, id, workspaceId);
  const name = normalizeName(canonicalName ?? '') || cleanAlias(m.normalized_name) || normalizeName(m.raw_name);
  if (!name) throw err('BAD_NAME', '无法从该条目得到人名');
  const personId = await ensurePersonByName(deps, name, undefined, undefined, m.meeting_id ?? undefined);
  if (!personId) throw err('BAD_NAME', `「${name}」被判定为非人物，未创建`);
  await deps.db.query(
    `UPDATE mn_people SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"person_kind":"person"}'::jsonb
      WHERE id = $1 AND workspace_id = $2::uuid AND (metadata->>'person_kind') IS NULL`,
    [personId, m.workspace_id],
  );
  return bindUnresolvedMention(deps.db, id, personId, { resolution: 'created', workspaceId });
}

export async function ignoreUnresolvedMention(db: Db, id: string, reason?: string, workspaceId?: string | null): Promise<{ ok: true; alsoResolved: number }> {
  const m = await loadMention(db, id, workspaceId);
  if (!m.workspace_id) throw err('NO_WORKSPACE', '无法确定该条目的工作区');
  await db.query(
    `INSERT INTO mn_name_ignore (workspace_id, normalized_name, reason) VALUES ($1::uuid, $2, $3)
     ON CONFLICT (workspace_id, normalized_name) DO NOTHING`,
    [m.workspace_id, matchKey(m.normalized_name), reason ?? null],
  );
  await db.query(
    `UPDATE mn_unresolved_mentions SET status = 'resolved', resolution = 'ignored', resolved_at = NOW()
      WHERE id = $1 AND status = 'pending' AND workspace_id = $2::uuid RETURNING id`,
    [m.id, m.workspace_id],
  );
  const alsoResolved = await closeSameName(db, m, 'ignored', null);
  return { ok: true, alsoResolved };
}

export async function rejectMentionCandidate(db: Db, id: string, personId: string, workspaceId?: string | null): Promise<boolean> {
  const r = await db.query(
    `UPDATE mn_unresolved_mentions
        SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{rejected_ids}',
              COALESCE(metadata->'rejected_ids', '[]'::jsonb) || to_jsonb($2::text), true),
            candidates = COALESCE((SELECT jsonb_agg(c) FROM jsonb_array_elements(candidates) c WHERE c->>'id' <> $2), '[]'::jsonb)
      WHERE id = $1 AND status = 'pending' ${workspaceId ? 'AND workspace_id=$3::uuid' : ''} RETURNING id`,
    workspaceId ? [id, personId, workspaceId] : [id, personId],
  );
  return (r.rows?.length ?? 0) > 0;
}

// storylines/repository.ts — 故事线唯一写入接口（App 2 公开契约，ADR-006 P4.4）
//
// App 1 的议题谱系计算只产出数据，经 ingestTopicLineage() 写入；每日健康降级经 decayStorylineHealth()。
// workspaceId 为必填显式参数（规则 9），所有查询显式按 workspace_id 过滤。

import { assignStorylineTopic } from './topics.js';
import { mergeStoryline, topicKey, type HealthState, type StorylineMember, type StorylineState, type TopicLineageInput } from './engine.js';

export interface StorylineQueryClient {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

export interface IngestTopicLineageArgs {
  workspaceId: string;
  scopeId: string | null;
  topics: TopicLineageInput[];
}

export interface IngestTopicLineageResult {
  upserted: number;
  membersWritten: number;
  skipped: number;
}

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

async function loadExisting(
  db: StorylineQueryClient,
  workspaceId: string,
  scopeId: string | null,
  key: string,
): Promise<{ id: string; state: StorylineState } | null> {
  const r = await db.query(
    `SELECT id::text AS id, label, label_source, birth_meeting_id::text AS birth_meeting_id, health_state,
            last_active_at, mention_count
       FROM content_storylines
      WHERE workspace_id = $1::uuid
        AND COALESCE(scope_id, '${ZERO_UUID}'::uuid) = COALESCE($2::uuid, '${ZERO_UUID}'::uuid)
        AND topic_key = $3`,
    [workspaceId, scopeId, key],
  );
  const row = r.rows[0];
  if (!row) return null;
  const mr = await db.query(
    `SELECT source_kind, source_id, role, decision_id, at, event, pinned
       FROM content_storyline_members
      WHERE workspace_id = $1::uuid AND storyline_id = $2::uuid
      ORDER BY ordinal`,
    [workspaceId, row.id],
  );
  const members: StorylineMember[] = mr.rows.map((m: any) => ({
    sourceKind: m.source_kind,
    sourceId: String(m.source_id),
    role: String(m.role),
    decisionId: m.decision_id ?? null,
    at: m.at ?? null,
    event: typeof m.event === 'string' ? JSON.parse(m.event) : m.event ?? {},
    pinned: Boolean(m.pinned),
  }));
  return {
    id: row.id,
    state: {
      label: String(row.label),
      labelSource: row.label_source === 'manual' ? 'manual' : 'auto',
      birthMeetingId: row.birth_meeting_id ?? null,
      healthState: row.health_state as HealthState,
      lastActiveAt: row.last_active_at ? new Date(row.last_active_at).toISOString() : null,
      mentionCount: Number(row.mention_count) || 0,
      members,
    },
  };
}

/** 写入一个 scope 的议题谱系（幂等；成员只增不减；人工命名受保护）。 */
export async function ingestTopicLineage(
  db: StorylineQueryClient,
  args: IngestTopicLineageArgs,
): Promise<IngestTopicLineageResult> {
  const workspaceId = String(args.workspaceId ?? '').trim();
  if (!workspaceId) throw new Error('ingestTopicLineage: workspaceId is required');
  const out: IngestTopicLineageResult = { upserted: 0, membersWritten: 0, skipped: 0 };

  for (const topic of args.topics) {
    const key = topic.identityKey ? String(topic.identityKey).slice(0, 200) : topicKey(topic.topic);
    if (!key) {
      out.skipped++;
      continue;
    }
    const existing = await loadExisting(db, workspaceId, args.scopeId, key);
    const next = mergeStoryline(existing?.state ?? null, topic);

    const ruleLine = topic.confirmedTopicId !== undefined;
    const ins = await db.query(
      `INSERT INTO content_storylines
         (workspace_id, scope_id, topic_key, label, label_source, birth_meeting_id, health_state,
          last_active_at, mention_count)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7, $8::timestamptz, $9)
       ON CONFLICT (workspace_id, COALESCE(scope_id, '${ZERO_UUID}'::uuid), topic_key)
       DO UPDATE SET
         label = CASE WHEN content_storylines.label_source = 'manual' THEN content_storylines.label ELSE EXCLUDED.label END,
         birth_meeting_id = EXCLUDED.birth_meeting_id,
         health_state = EXCLUDED.health_state,
         last_active_at = EXCLUDED.last_active_at,
         mention_count = GREATEST(content_storylines.mention_count, EXCLUDED.mention_count),
         merged_into = NULL,
         updated_at = NOW()
       WHERE NOT $10::boolean OR content_storylines.merged_into IS NULL
       RETURNING id::text AS id`,
      [workspaceId, args.scopeId, key, ruleLine ? topic.topic : next.label, next.labelSource, next.birthMeetingId,
        next.healthState, next.lastActiveAt, ruleLine ? next.members.length : next.mentionCount, ruleLine],
    );
    if (!ins.rows.length) {
      out.skipped++;
      continue;
    }
    const storylineId = String(ins.rows[0].id);
    if (topic.confirmedTopicId) await assignStorylineTopic(db, workspaceId, storylineId, topic.confirmedTopicId, 'rule');
    out.upserted++;

    for (let i = 0; i < next.members.length; i++) {
      const m = next.members[i];
      await db.query(
        `INSERT INTO content_storyline_members
           (workspace_id, storyline_id, ordinal, source_kind, source_id, role, decision_id, at, event, pinned)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
         ON CONFLICT (storyline_id, source_kind, source_id, role, COALESCE(decision_id, ''))
         DO UPDATE SET
           ordinal = EXCLUDED.ordinal,
           at = CASE WHEN content_storyline_members.pinned THEN content_storyline_members.at ELSE EXCLUDED.at END,
           event = CASE WHEN content_storyline_members.pinned THEN content_storyline_members.event ELSE EXCLUDED.event END`,
        [workspaceId, storylineId, i + 1, m.sourceKind, m.sourceId, m.role, m.decisionId, m.at,
          JSON.stringify(m.event), m.pinned],
      );
      out.membersWritten++;
    }

    // 语义组解散（比如会议映射后只剩 1 场）：锚点问题重新单独成线时，收起旧的 sem:<锚点> 合并线
    if (!topic.identityKey && topic.sourceQuestionId) {
      await db.query(
        `UPDATE content_storylines SET merged_into = $4::uuid, updated_at = NOW()
          WHERE workspace_id = $1::uuid
            AND COALESCE(scope_id, '${ZERO_UUID}'::uuid) = COALESCE($2::uuid, '${ZERO_UUID}'::uuid)
            AND topic_key = $3 AND id <> $4::uuid AND label_source <> 'manual' AND merged_into IS NULL`,
        [workspaceId, args.scopeId, `sem:${topic.sourceQuestionId}`, storylineId],
      );
    }

    const absorbs = (topic.absorbs ?? []).map((k) => String(k).slice(0, 200)).filter((k) => k && k !== key);
    if (absorbs.length > 0) {
      await db.query(
        `UPDATE content_storylines SET merged_into = $4::uuid, updated_at = NOW()
          WHERE workspace_id = $1::uuid
            AND COALESCE(scope_id, '${ZERO_UUID}'::uuid) = COALESCE($2::uuid, '${ZERO_UUID}'::uuid)
            AND topic_key = ANY($3::text[])
            AND id <> $4::uuid
            AND label_source <> 'manual'
            AND merged_into IS DISTINCT FROM $4::uuid`,
        [workspaceId, args.scopeId, absorbs, storylineId],
      );
    }
  }
  return out;
}

/**
 * 同一场会议的多份文档映射到规范会议后，修正已有故事线成员（护栏 2 唯一的例外：这是更正身份，不是删证据）。
 * 成员的会议 id 改为规范会议；改完重复的（同线、同会议、同角色、同决策）只留一条（pinned 优先、原本就是规范会议的优先）；
 * 受影响线的 mention_count 重算为不同会议数，birth_meeting_id 同步映射。
 */
export async function remapStorylineMeetings(
  db: StorylineQueryClient,
  workspaceId: string,
  scopeId: string | null,
  sameAs: Map<string, string>,
): Promise<{ deleted: number; updated: number }> {
  const ws = String(workspaceId ?? '').trim();
  if (!ws) throw new Error('remapStorylineMeetings: workspaceId is required');
  if (sameAs.size === 0) return { deleted: 0, updated: 0 };
  const from = [...sameAs.keys()];
  const to = from.map((f) => sameAs.get(f)!);
  const scopeCond = `COALESCE(s.scope_id, '${ZERO_UUID}'::uuid) = COALESCE($4::uuid, '${ZERO_UUID}'::uuid)`;

  const affected = await db.query(
    `SELECT DISTINCT m.storyline_id::text AS id
       FROM content_storyline_members m JOIN content_storylines s ON s.id = m.storyline_id
      WHERE m.workspace_id = $1::uuid AND m.source_kind = 'meeting' AND m.source_id = ANY($2::text[]) AND ${scopeCond}
        AND $3::text[] IS NOT NULL`,
    [ws, from, to, scopeId],
  );
  const ids = affected.rows.map((r: any) => r.id);
  if (ids.length === 0) return { deleted: 0, updated: 0 };

  const del = await db.query(
    `WITH p AS (SELECT * FROM unnest($2::text[], $3::text[]) AS p(f, t)),
          x AS (
            SELECT m.ctid AS c,
                   row_number() OVER (
                     PARTITION BY m.storyline_id, COALESCE(p.t, m.source_id), m.role, COALESCE(m.decision_id, '')
                     ORDER BY m.pinned DESC, (p.f IS NULL) DESC, m.at NULLS LAST, m.source_id
                   ) AS rn
              FROM content_storyline_members m LEFT JOIN p ON p.f = m.source_id
             WHERE m.workspace_id = $1::uuid AND m.source_kind = 'meeting' AND m.storyline_id = ANY($4::uuid[]))
     DELETE FROM content_storyline_members WHERE ctid IN (SELECT c FROM x WHERE rn > 1)`,
    [ws, from, to, ids],
  );
  const upd = await db.query(
    `UPDATE content_storyline_members m
        SET source_id = p.t,
            event = CASE WHEN m.event ? 'meeting_id' THEN jsonb_set(m.event, '{meeting_id}', to_jsonb(p.t)) ELSE m.event END
       FROM unnest($2::text[], $3::text[]) AS p(f, t)
      WHERE m.workspace_id = $1::uuid AND m.source_kind = 'meeting' AND m.source_id = p.f AND m.storyline_id = ANY($4::uuid[])`,
    [ws, from, to, ids],
  );
  await db.query(
    `UPDATE content_storylines s
        SET mention_count = GREATEST(1, (SELECT count(DISTINCT m.source_id) FROM content_storyline_members m
                                          WHERE m.storyline_id = s.id AND m.source_kind = 'meeting')),
            birth_meeting_id = COALESCE(
              (SELECT p.t::uuid FROM unnest($2::text[], $3::text[]) AS p(f, t) WHERE p.f = s.birth_meeting_id::text LIMIT 1),
              s.birth_meeting_id),
            updated_at = NOW()
      WHERE s.workspace_id = $1::uuid AND s.id = ANY($4::uuid[])`,
    [ws, from, to, ids],
  );
  return { deleted: del.rowCount ?? 0, updated: upd.rowCount ?? 0 };
}

export interface DecayRow {
  health_state: string;
  n: number;
  scope_ids: string[];
}

/** 每日健康降级：超过 endangeredDays 没被提起 → endangered，超过 deadDays → dead（只降不升）。 */
export async function decayStorylineHealth(
  db: StorylineQueryClient,
  nowIso: string,
  endangeredDays: number,
  deadDays: number,
): Promise<DecayRow[]> {
  const r = await db.query(
    `/* l3:daily:endangered */
WITH tgt AS (
  SELECT t.id,
         CASE WHEN t.last_active_at < $1::timestamptz - make_interval(days => $3::int) THEN 'dead' ELSE 'endangered' END AS next_state
    FROM content_storylines t
   WHERE t.last_active_at IS NOT NULL
     AND t.last_active_at < $1::timestamptz - make_interval(days => $2::int)
     AND t.health_state <> 'dead'
), upd AS (
  UPDATE content_storylines t SET health_state = tgt.next_state, updated_at = NOW()
    FROM tgt
   WHERE t.id = tgt.id AND t.health_state <> tgt.next_state
  RETURNING t.health_state, t.scope_id
)
SELECT health_state, count(*)::int AS n,
       COALESCE(array_agg(DISTINCT scope_id::text) FILTER (WHERE scope_id IS NOT NULL), '{}'::text[]) AS scope_ids
  FROM upd GROUP BY health_state`,
    [nowIso, endangeredDays, deadDays],
  );
  return (r.rows ?? []) as DecayRow[];
}

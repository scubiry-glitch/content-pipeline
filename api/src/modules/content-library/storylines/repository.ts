// storylines/repository.ts — 故事线唯一写入接口（App 2 公开契约，ADR-006 P4.4）
//
// App 1 的议题谱系计算只产出数据，经 ingestTopicLineage() 写入；每日健康降级经 decayStorylineHealth()。
// workspaceId 为必填显式参数（规则 9），所有查询显式按 workspace_id 过滤。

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
       RETURNING id::text AS id`,
      [workspaceId, args.scopeId, key, next.label, next.labelSource, next.birthMeetingId,
        next.healthState, next.lastActiveAt, next.mentionCount],
    );
    const storylineId = String(ins.rows[0]?.id ?? existing?.id);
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

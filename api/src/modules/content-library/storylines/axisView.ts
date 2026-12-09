// ADR-006 身份统一 · 阶段 4：故事线三轴观察（会议纪要 people / projects / knowledge）。
// 数据路径：线成员(meeting_id) → mn_scope_members → mn_scopes → mn_axis_versions 最新快照；
// 轴成员归类：线会议的问题 owner → mn_people → registry person entry（external_key 反查）。
// 诚实设计：某轴无快照/无数据时返回 status='no_data'，前端明确标注，不造假。
import type { PoolClient } from 'pg';

export interface AxisViewScope {
  id: string;
  kind: string;
  name: string;
  slug: string;
  meetingCount: number;
  registryEntryId: string | null;
}

export interface AxisSnapshotView {
  status: 'ready' | 'no_data';
  sourceScopeId: string | null;
  versionLabel: string | null;
  generatedAt: string | null;
  summary: {
    items: Array<{ text: string; meta?: Record<string, unknown> }>;
    total: number;
  } | null;
}

export interface AxisPersonEntry {
  entryId: string | null;
  name: string;
  questionCount: number;
}

export interface StorylineAxisView {
  lineId: string;
  topicKey: string;
  label: string;
  scopes: AxisViewScope[];
  axes: { people: AxisSnapshotView; projects: AxisSnapshotView; knowledge: AxisSnapshotView };
  people: AxisPersonEntry[];
  questions: Array<{ id: string; text: string; category: string | null; status: string; ownerName: string | null }>;
  knowledgeItems: Array<{ id: string; text: string; domain: string | null; authorName: string | null }>;
}

const trim = (s: unknown, n = 160) => (typeof s === 'string' ? s.slice(0, n) : '');

/** 从轴快照 JSONB 抽取核心条目列表。结构：snapshot[axis] 为对象，内层各键是数组（commitments/risks/judgments…） */
function summarizeSnapshot(axis: string, snapshot: Record<string, unknown> | null): AxisSnapshotView['summary'] {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const snap = snapshot as Record<string, unknown>;
  const parts: Array<{ text: string; meta?: Record<string, unknown> }> = [];
  let total = 0;
  const pushBucket = (kind: string, v: unknown[], cap: number) => {
    total += v.length;
    for (const x of v.slice(0, cap)) {
      const o = x as Record<string, unknown>;
      const text = typeof o?.text === 'string' && o.text ? o.text
        : typeof o?.name === 'string' && o.name ? o.name : null;
      if (text) {
        parts.push({
          text: trim(text, 140),
          meta: {
            kind, domain: o.domain ?? undefined, severity: o.severity ?? undefined,
            trend: o.trend ?? undefined, reuseCount: o.reuse_count ?? undefined,
            status: o.status ?? undefined,
          },
        });
      }
    }
  };
  const bucket = snap[axis];
  if (bucket && typeof bucket === 'object' && !Array.isArray(bucket)) {
    for (const [k, v] of Object.entries(bucket as Record<string, unknown>)) {
      if (Array.isArray(v)) pushBucket(k, v, 3);
    }
  } else if (Array.isArray(bucket)) {
    pushBucket(axis, bucket, 8);
  } else {
    // 兜底：顶层任意数组桶
    for (const [k, v] of Object.entries(snap)) {
      if (Array.isArray(v) && !k.startsWith('_')) pushBucket(k, v, 3);
    }
  }
  return total > 0 ? { total, items: parts.slice(0, 8) } : null;
}

export async function readStorylineAxisViewByKey(db: PoolClient, ws: string, key: string): Promise<StorylineAxisView | null> {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const idRow = UUID_RE.test(key)
    ? await db.query(`SELECT id FROM content_storylines WHERE workspace_id=$1::uuid AND id=$2::uuid`, [ws, key])
    : await db.query(`SELECT id FROM content_storylines WHERE workspace_id=$1::uuid AND topic_key=$2`, [ws, decodeURIComponent(key)]);
  const lineId = (idRow.rows[0] as { id: string } | undefined)?.id;
  return lineId ? readStorylineAxisView(db, ws, lineId) : null;
}

export async function readStorylineAxisView(db: PoolClient, ws: string, lineId: string): Promise<StorylineAxisView | null> {
  const line = await db.query(
    `SELECT id, topic_key, label FROM content_storylines WHERE workspace_id=$1::uuid AND id=$2::uuid`,
    [ws, lineId],
  );
  if (!line.rows[0]) return null;
  const { topic_key: topicKey, label } = line.rows[0] as { id: string; topic_key: string; label: string };

  // 1) 线 → 会议 → scopes（按会议数排序，top 3）
  const scopesR = await db.query(
    `WITH line_meetings AS (
       SELECT DISTINCT sm.source_id::uuid AS meeting_id
         FROM content_storyline_members sm
        WHERE sm.workspace_id=$1::uuid AND sm.storyline_id=$2::uuid AND sm.source_kind='meeting'
     )
     SELECT s.id, s.kind, s.name, s.slug, count(DISTINCT lm.meeting_id) AS meeting_count,
            r.id AS registry_entry_id
       FROM line_meetings lm
       JOIN mn_scope_members smm ON smm.meeting_id = lm.meeting_id AND smm.workspace_id=$1::uuid
       JOIN mn_scopes s ON s.id = smm.scope_id
       LEFT JOIN kernel_registry_entries r
         ON r.workspace_id=$1::uuid AND r.kind='scope' AND r.external_key = 'mn_scope:' || s.id::text
      GROUP BY s.id, s.kind, s.name, s.slug, r.id
      ORDER BY meeting_count DESC
      LIMIT 3`,
    [ws, lineId],
  );
  const scopes = scopesR.rows as Array<{ id: string; kind: string; name: string; slug: string; meeting_count: string; registry_entry_id: string | null }>;
  const scopeViews: AxisViewScope[] = scopes.map((s) => ({
    id: s.id, kind: s.kind, name: s.name, slug: s.slug,
    meetingCount: Number(s.meeting_count), registryEntryId: s.registry_entry_id,
  }));
  const scopeIds = scopeViews.map((s) => s.id);

  // 2) 各轴最新快照（scope 级优先，library 全库兜底）
  const axes: Record<string, AxisSnapshotView> = {};
  if (scopeIds.length > 0) {
    const snapR = await db.query(
      `SELECT DISTINCT ON (scope_kind, axis, scope_id)
              scope_kind, scope_id::text AS scope_id, axis, version_label, snapshot, created_at
         FROM mn_axis_versions
        WHERE workspace_id=$1::uuid
          AND axis IN ('people','projects','knowledge')
          AND ((scope_kind IN ('project','topic') AND scope_id = ANY($2::uuid[]))
               OR (scope_kind = 'library' AND scope_id IS NULL))
        ORDER BY scope_kind, axis, scope_id, created_at DESC`,
      [ws, scopeIds],
    );
    for (const axis of ['people', 'projects', 'knowledge']) {
      const scopeHit = (snapR.rows as Array<{ scope_kind: string; scope_id: string; axis: string; version_label: string; snapshot: Record<string, unknown>; created_at: string }>)
        .find((r) => r.axis === axis && scopeIds.includes(r.scope_id));
      const libHit = (snapR.rows as Array<Record<string, unknown>>).find((r) => r.axis === axis && r.scope_kind === 'library');
      const hit = scopeHit ?? libHit;
      axes[axis] = hit
        ? {
            status: 'ready',
            sourceScopeId: (hit.scope_id as string | null) ?? null,
            versionLabel: hit.version_label as string,
            generatedAt: hit.created_at as string,
            summary: summarizeSnapshot(axis, (hit.snapshot as Record<string, unknown> | null) ?? null),
          }
        : { status: 'no_data', sourceScopeId: null, versionLabel: null, generatedAt: null, summary: null };
    }
  } else {
    for (const axis of ['people', 'projects', 'knowledge']) {
      axes[axis] = { status: 'no_data', sourceScopeId: null, versionLabel: null, generatedAt: null, summary: null };
    }
  }

  // 3) people 轴成员：线会议所提问题的 owner → mn_people → registry person entry
  const peopleR = await db.query(
    `WITH line_meetings AS (
       SELECT DISTINCT sm.source_id::uuid AS meeting_id
         FROM content_storyline_members sm
        WHERE sm.workspace_id=$1::uuid AND sm.storyline_id=$2::uuid AND sm.source_kind='meeting'
     )
     SELECT r.id AS entry_id, p.canonical_name AS name, count(q.id) AS question_count
       FROM line_meetings lm
       JOIN mn_open_questions q
         ON (q.first_raised_meeting_id = lm.meeting_id OR q.last_raised_meeting_id = lm.meeting_id)
        AND q.workspace_id=$1::uuid AND q.owner_person_id IS NOT NULL AND q.node_status='active'
       JOIN mn_people p ON p.id = q.owner_person_id
       LEFT JOIN kernel_registry_entries r
         ON r.workspace_id=$1::uuid AND r.kind='entity' AND r.role='person' AND r.external_key = 'mn_people:' || p.id::text
      GROUP BY r.id, p.canonical_name
      ORDER BY question_count DESC
      LIMIT 12`,
    [ws, lineId],
  );
  const people = (peopleR.rows as Array<{ entry_id: string | null; name: string; question_count: string }>).map((x) => ({
    entryId: x.entry_id, name: x.name, questionCount: Number(x.question_count),
  }));

  // 4) projects 轴成员：线会议所提的问题（默认 projects 轴；042 映射 mn.question → projects）
  const qR = await db.query(
    `WITH line_meetings AS (
       SELECT DISTINCT sm.source_id::uuid AS meeting_id
         FROM content_storyline_members sm
        WHERE sm.workspace_id=$1::uuid AND sm.storyline_id=$2::uuid AND sm.source_kind='meeting'
     )
     SELECT DISTINCT ON (q.id) q.id, q.text, q.category, q.status, p.canonical_name AS owner_name
       FROM line_meetings lm
       JOIN mn_open_questions q
         ON (q.first_raised_meeting_id = lm.meeting_id OR q.last_raised_meeting_id = lm.meeting_id)
        AND q.workspace_id=$1::uuid AND q.node_status='active'
       LEFT JOIN mn_people p ON p.id = q.owner_person_id
      ORDER BY q.id, q.times_raised DESC NULLS LAST
      LIMIT 20`,
    [ws, lineId],
  );
  const questions = (qR.rows as Array<{ id: string; text: string; category: string | null; status: string; owner_name: string | null }>).map((x) => ({
    id: x.id, text: trim(x.text, 200), category: x.category, status: x.status, ownerName: x.owner_name,
  }));

  // 5) knowledge 轴成员：线会议产出的可复用判断（mn.judgment → knowledge 轴；042 映射）
  const kR = await db.query(
    `WITH line_meetings AS (
       SELECT DISTINCT sm.source_id::uuid AS meeting_id
         FROM content_storyline_members sm
        WHERE sm.workspace_id=$1::uuid AND sm.storyline_id=$2::uuid AND sm.source_kind='meeting'
     )
     SELECT j.id, j.text, j.domain, p.canonical_name AS author_name, j.reuse_count
       FROM line_meetings lm
       JOIN mn_judgments j ON j.abstracted_from_meeting_id = lm.meeting_id
        AND j.workspace_id=$1::uuid AND j.node_status='active'
       LEFT JOIN mn_people p ON p.id = j.author_person_id
      ORDER BY j.reuse_count DESC NULLS LAST, j.created_at DESC
      LIMIT 12`,
    [ws, lineId],
  );
  const knowledgeItems = (kR.rows as Array<{ id: string; text: string; domain: string | null; author_name: string | null; reuse_count: string | null }>).map((x) => ({
    id: x.id, text: trim(x.text, 200), domain: x.domain, authorName: x.author_name,
    reuseCount: Number(x.reuse_count ?? 0),
  }));

  return {
    lineId, topicKey, label,
    scopes: scopeViews,
    axes: { people: axes.people!, projects: axes.projects!, knowledge: axes.knowledge! },
    people, questions, knowledgeItems,
  };
}

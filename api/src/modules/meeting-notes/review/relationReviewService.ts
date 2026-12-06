// review/relationReviewService.ts — 待确认关系（proposed）复核（ADR-005 §9.1 复核工作台 / §10 / G2.4）
//
// - 列表：默认 status='proposed'（Stage 2 中 / 高风险关系置信度低于门槛的边），附两端节点文本与会议标题
// - 确认：→ active；驳回：→ rejected。两者都把 created_by 改为 'human'：
//     · human 边永远不会被重跑 / 重放覆盖（relationStore.replaceRelationsForSource 跳过）
//     · rejected 边阻止 LLM 再次生成同一条边
// - 复核信息写进 attrs.review（action / by / at / reason / 复核前的 status 与 created_by），可审计
// - 传入 eventBus 时，复核后发 relation.changed（G3.2）→ L3 传播（派生字段 / needs_review / 风险热度 / dirty）

import type { DatabaseAdapter, EventBusAdapter } from '../types.js';
import { emitRelationChanged } from '../l3/propagation.js';

export class RelationReviewError extends Error {
  constructor(public code: 'NOT_FOUND' | 'WS_MISMATCH' | 'NOT_PENDING', message: string) {
    super(message);
  }
}

export interface ReviewNode { type: string; id: string; text: string | null; meetingId: string | null }

export interface ReviewRelation {
  id: string;
  workspaceId: string;
  rel: string;
  layer: string;
  status: string;
  createdBy: string;
  confidence: number | null;
  meetingId: string | null;
  meetingTitle: string | null;
  meetingDate: string | null;
  promptVersion: string | null;
  evidence: unknown;
  attrs: Record<string, unknown>;
  createdAt: string | null;
  src: ReviewNode;
  dst: ReviewNode;
}

const REVIEW_STATUSES = ['proposed', 'active', 'rejected'];

/** 节点类型 → 取文本的表与列（mn_relations 的多态端点） */
const NODE_TEXT: Record<string, { table: string; text: string; meeting: string }> = {
  'mn.decision': { table: 'mn_decisions', text: 'title', meeting: 'meeting_id' },
  'mn.commitment': { table: 'mn_commitments', text: 'text', meeting: 'meeting_id' },
  'mn.assumption': { table: 'mn_assumptions', text: 'text', meeting: 'meeting_id' },
  'mn.question': { table: 'mn_open_questions', text: 'text', meeting: 'first_raised_meeting_id' },
  'mn.risk': { table: 'mn_risks', text: 'text', meeting: `metadata->>'firstRaisedMeetingId'` },
  'mn.judgment': { table: 'mn_judgments', text: 'text', meeting: 'abstracted_from_meeting_id' },
  'mn.counterfactual': { table: 'mn_counterfactuals', text: 'rejected_path', meeting: 'meeting_id' },
  'mn.meeting': { table: 'assets', text: `COALESCE(NULLIF(trim(title), ''), metadata->>'title')`, meeting: 'id' },
  'content.entity': { table: 'content_entities', text: 'canonical_name', meeting: 'NULL' },
};

async function loadNodeTexts(
  db: DatabaseAdapter,
  nodes: Array<{ type: string; id: string }>,
): Promise<Map<string, { text: string | null; meetingId: string | null }>> {
  const byType = new Map<string, Set<string>>();
  for (const n of nodes) {
    if (!NODE_TEXT[n.type]) continue;
    if (!byType.has(n.type)) byType.set(n.type, new Set());
    byType.get(n.type)!.add(n.id);
  }
  const out = new Map<string, { text: string | null; meetingId: string | null }>();
  for (const [type, ids] of byType) {
    const spec = NODE_TEXT[type];
    try {
      const r = await db.query(
        `SELECT id::text AS id, ${spec.text} AS text, (${spec.meeting})::text AS meeting_id
           FROM ${spec.table}
          WHERE id::text = ANY($1::text[])`,
        [[...ids]],
      );
      for (const row of r.rows ?? []) {
        out.set(`${type}|${row.id}`, { text: row.text ?? null, meetingId: row.meeting_id ?? null });
      }
    } catch (e) {
      console.warn(`[relationReview] 读取 ${type} 节点文本失败:`, (e as Error).message);
    }
  }
  return out;
}

const iso = (d: unknown): string | null => {
  if (d == null) return null;
  const t = new Date(d as string).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

export async function listRelationsForReview(
  db: DatabaseAdapter,
  opts: { workspaceId?: string | null; status?: string; rel?: string; meetingId?: string; limit?: number } = {},
): Promise<ReviewRelation[]> {
  const statuses = opts.status === 'all'
    ? REVIEW_STATUSES
    : REVIEW_STATUSES.includes(String(opts.status)) ? [String(opts.status)] : ['proposed'];
  const params: unknown[] = [statuses];
  const where: string[] = [`r.status = ANY($1::text[])`];
  if (opts.workspaceId) {
    params.push(opts.workspaceId);
    where.push(`r.workspace_id = $${params.length}::uuid`);
  }
  if (opts.rel) {
    params.push(opts.rel);
    where.push(`r.rel = $${params.length}`);
  }
  if (opts.meetingId) {
    params.push(opts.meetingId);
    where.push(`r.meeting_id = $${params.length}::uuid`);
  }
  const n = Number(opts.limit);
  params.push(Math.min(500, Math.max(1, Number.isFinite(n) ? Math.floor(n) : 100)));
  const r = await db.query(
    `SELECT r.id, r.workspace_id, r.src_type, r.src_id, r.dst_type, r.dst_id, r.rel, r.layer,
            r.meeting_id, r.meeting_date, r.evidence, r.attrs, r.confidence, r.created_by, r.status,
            r.prompt_version, r.created_at,
            COALESCE(NULLIF(trim(a.title), ''), a.metadata->>'title') AS meeting_title
       FROM mn_relations r
       LEFT JOIN assets a ON a.id::text = r.meeting_id::text
      WHERE ${where.join(' AND ')}
      ORDER BY r.meeting_date DESC NULLS LAST, r.confidence DESC NULLS LAST, r.created_at DESC
      LIMIT $${params.length}`,
    params,
  );
  const rows = r.rows ?? [];
  const texts = await loadNodeTexts(db, rows.flatMap((x: any) => [
    { type: String(x.src_type), id: String(x.src_id) },
    { type: String(x.dst_type), id: String(x.dst_id) },
  ]));
  const node = (type: string, id: string): ReviewNode => {
    const t = texts.get(`${type}|${id}`);
    return { type, id, text: t?.text ?? null, meetingId: t?.meetingId ?? null };
  };
  return rows.map((x: any) => ({
    id: String(x.id),
    workspaceId: String(x.workspace_id),
    rel: String(x.rel),
    layer: String(x.layer),
    status: String(x.status),
    createdBy: String(x.created_by),
    confidence: x.confidence == null ? null : Number(x.confidence),
    meetingId: x.meeting_id ?? null,
    meetingTitle: x.meeting_title ?? null,
    meetingDate: iso(x.meeting_date),
    promptVersion: x.prompt_version ?? null,
    evidence: x.evidence ?? [],
    attrs: x.attrs ?? {},
    createdAt: iso(x.created_at),
    src: node(String(x.src_type), String(x.src_id)),
    dst: node(String(x.dst_type), String(x.dst_id)),
  }));
}

async function review(
  db: DatabaseAdapter,
  id: string,
  action: 'confirm' | 'reject',
  opts: { workspaceId?: string | null; userId?: string | null; reason?: string | null; eventBus?: EventBusAdapter | null },
): Promise<{ id: string; status: string; createdBy: string; rel: string }> {
  const cur = await db.query(
    `SELECT id, workspace_id, status, created_by, rel, attrs FROM mn_relations WHERE id = $1::uuid`,
    [id],
  );
  const row = cur.rows?.[0];
  if (!row) throw new RelationReviewError('NOT_FOUND', `relation ${id} not found`);
  if (opts.workspaceId && String(row.workspace_id) !== opts.workspaceId) {
    throw new RelationReviewError('WS_MISMATCH', 'relation 不属于当前 workspace');
  }
  if (row.status !== 'proposed' && row.status !== 'active') {
    throw new RelationReviewError('NOT_PENDING', `relation 当前状态为 ${row.status}，不能复核`);
  }
  const next = action === 'confirm' ? 'active' : 'rejected';
  const attrs = {
    ...(row.attrs && typeof row.attrs === 'object' ? row.attrs : {}),
    review: {
      action,
      by: opts.userId ?? null,
      at: new Date().toISOString(),
      ...(opts.reason ? { reason: String(opts.reason).slice(0, 500) } : {}),
      previousStatus: row.status,
      previousCreatedBy: row.created_by,
    },
  };
  const upd = await db.query(
    `UPDATE mn_relations
        SET status = $2, created_by = 'human', attrs = $3::jsonb, updated_at = NOW()
      WHERE id = $1::uuid
      RETURNING id, status, created_by, rel`,
    [id, next, JSON.stringify(attrs)],
  );
  const u = upd.rows?.[0] ?? { id, status: next, created_by: 'human', rel: row.rel };
  await emitRelationChanged(
    { eventBus: opts.eventBus },
    { workspaceId: row.workspace_id ? String(row.workspace_id) : null, relationIds: [String(row.id ?? id)], cause: `review.${action}` },
  );
  return { id: String(u.id ?? id), status: String(u.status ?? next), createdBy: String(u.created_by ?? 'human'), rel: String(u.rel ?? row.rel) };
}

export function confirmRelation(
  db: DatabaseAdapter,
  id: string,
  opts: { workspaceId?: string | null; userId?: string | null; eventBus?: EventBusAdapter | null } = {},
) {
  return review(db, id, 'confirm', opts);
}

export function rejectRelation(
  db: DatabaseAdapter,
  id: string,
  opts: { workspaceId?: string | null; userId?: string | null; reason?: string | null; eventBus?: EventBusAdapter | null } = {},
) {
  return review(db, id, 'reject', opts);
}

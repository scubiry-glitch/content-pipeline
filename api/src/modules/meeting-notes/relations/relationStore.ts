// relations/relationStore.ts — mn_relations 仓储（ADR-005 §5.2 / G1.1）
//
// 规则：
//  - 唯一键 (src_type, src_id, dst_type, dst_id, rel, meeting_id)，meeting_id 为 NULL 也唯一
//    （migration 040 的 COALESCE 表达式唯一索引）
//  - human 边永远不会被 LLM / 规则覆盖；rejected 边阻止再次生成同一条边
//  - 按来源替换：只替换同一会议、同一层、同一 stage（prompt_version 中 '@' 前的部分）的 llm 边，
//    新结果里没有的旧 llm 边标 retracted；其它 stage、规则、human 边不动
//  - 端点节点被 retracted 时，级联把 llm / rule 边标 retracted（human 边保留，由视图按端点状态过滤）

import type { DatabaseAdapter } from '../types.js';

export type RelationLayer = 'L1' | 'L2' | 'L3';
export type RelationCreator = 'llm' | 'rule' | 'human';
export type RelationStatus = 'proposed' | 'active' | 'rejected' | 'retracted';

export interface RelationInput {
  workspaceId: string;
  srcType: string;
  srcId: string;
  dstType: string;
  dstId: string;
  rel: string;
  layer: RelationLayer;
  meetingId?: string | null;
  meetingDate?: string | Date | null;
  evidence?: Array<{ turn?: number; quote?: string; [k: string]: unknown }>;
  attrs?: Record<string, unknown>;
  confidence?: number | null;
  createdBy: RelationCreator;
  status?: RelationStatus;
  runId?: string | null;
  promptVersion?: string | null;
}

/** ADR §4.4 关系目录：允许出现的层 + L2 风险等级（决定置信度门槛） */
export const RELATION_CATALOG: Record<string, { layers: RelationLayer[]; risk?: 'low' | 'mid' | 'high' }> = {
  // L1 · 单篇内
  underpins: { layers: ['L1'] },
  implements: { layers: ['L1'] },
  blocks: { layers: ['L1'] },
  resolves: { layers: ['L1', 'L2'], risk: 'mid' },
  rejected_at: { layers: ['L1'] },
  threatens: { layers: ['L1'] },
  inverse_of: { layers: ['L1'] },
  affects: { layers: ['L1'] },
  supports: { layers: ['L1'] },
  abstracted_from: { layers: ['L1'] },
  contested_by: { layers: ['L1'] },
  about: { layers: ['L1'] },
  // L2 · 跨会议
  progresses: { layers: ['L2'], risk: 'low' },
  completes: { layers: ['L2'], risk: 'high' },
  cancels: { layers: ['L2'], risk: 'high' },
  based_on: { layers: ['L2'], risk: 'low' },
  reaffirms: { layers: ['L2'], risk: 'low' },
  supersedes: { layers: ['L2'], risk: 'high' },
  confirms: { layers: ['L2'], risk: 'high' },
  falsifies: { layers: ['L2'], risk: 'high' },
  re_raises: { layers: ['L2'], risk: 'low' },
  reuses: { layers: ['L2'], risk: 'low' },
  validates: { layers: ['L2'], risk: 'mid' },
  invalidates: { layers: ['L2'], risk: 'mid' },
  same_as: { layers: ['L2'], risk: 'mid' },
  // L3 · 规则标记（director_concern → question 等 CEO 批注边也走 L3 / human）
  slipped: { layers: ['L3'] },
  needs_review: { layers: ['L3'] },
  chronic: { layers: ['L3'] },
  endangered: { layers: ['L3'] },
  review_due: { layers: ['L3'] },
  correlates_with: { layers: ['L3'] },
  concerns: { layers: ['L3'] },
  tracks: { layers: ['L3'] },
};

const NULL_UUID = '00000000-0000-0000-0000-000000000000';
const KEY_EXPR = `(src_type, src_id, dst_type, dst_id, rel, (COALESCE(meeting_id, '${NULL_UUID}'::uuid)))`;

export function relationKey(r: Pick<RelationInput, 'srcType' | 'srcId' | 'dstType' | 'dstId' | 'rel' | 'meetingId'>): string {
  return [r.srcType, r.srcId, r.dstType, r.dstId, r.rel, r.meetingId ?? NULL_UUID].join('|');
}

function rowKey(row: any): string {
  return [row.src_type, row.src_id, row.dst_type, row.dst_id, row.rel, row.meeting_id ?? NULL_UUID].join('|');
}

function stageOf(promptVersion: string | null | undefined): string {
  return String(promptVersion ?? '').split('@')[0];
}

function validate(r: RelationInput): void {
  if (!['L1', 'L2', 'L3'].includes(r.layer)) throw new Error(`relationStore: invalid layer ${r.layer}`);
  const cat = RELATION_CATALOG[r.rel];
  if (!cat) throw new Error(`relationStore: unknown rel '${r.rel}'`);
  if (!cat.layers.includes(r.layer)) throw new Error(`relationStore: rel '${r.rel}' 不属于 ${r.layer}`);
  if (!['llm', 'rule', 'human'].includes(r.createdBy)) throw new Error(`relationStore: invalid created_by ${r.createdBy}`);
}

/**
 * 写入或更新一条边，返回 id。已存在的 human / rejected 边不会被改动（仍返回其 id）。
 * human 写入可以覆盖任何边（人工结果优先）。
 */
export async function upsertRelation(db: DatabaseAdapter, r: RelationInput): Promise<string | null> {
  validate(r);
  const guard =
    r.createdBy === 'human'
      ? ''
      : `\n    WHERE mn_relations.created_by <> 'human' AND mn_relations.status <> 'rejected'`;
  const res = await db.query(
    `INSERT INTO mn_relations
       (workspace_id, src_type, src_id, dst_type, dst_id, rel, layer, meeting_id, meeting_date,
        evidence, attrs, confidence, created_by, status, run_id, prompt_version)
     VALUES ($1::uuid, $2, $3::uuid, $4, $5::uuid, $6, $7, $8::uuid, $9::timestamptz,
             $10::jsonb, $11::jsonb, $12, $13, $14, $15::uuid, $16)
     ON CONFLICT ${KEY_EXPR} DO UPDATE SET
       evidence = EXCLUDED.evidence,
       attrs = EXCLUDED.attrs,
       confidence = EXCLUDED.confidence,
       status = EXCLUDED.status,
       created_by = EXCLUDED.created_by,
       run_id = EXCLUDED.run_id,
       prompt_version = EXCLUDED.prompt_version,
       meeting_date = EXCLUDED.meeting_date,
       updated_at = NOW()${guard}
     RETURNING id`,
    [
      r.workspaceId,
      r.srcType,
      r.srcId,
      r.dstType,
      r.dstId,
      r.rel,
      r.layer,
      r.meetingId ?? null,
      r.meetingDate ?? null,
      JSON.stringify(r.evidence ?? []),
      JSON.stringify(r.attrs ?? {}),
      r.confidence ?? null,
      r.createdBy,
      r.status ?? 'active',
      r.runId ?? null,
      r.promptVersion ?? null,
    ],
  );
  return res.rows?.[0]?.id ?? null;
}

export interface ReplaceResult {
  written: number;
  retracted: number;
  skippedHuman: number;
  skippedRejected: number;
}

/**
 * 按来源替换一场会议某一层的 llm 边。
 * 来源 = 同一 stage（promptVersion 的 '@' 前缀），所以 prompt 版本升级后旧版本的边也会被替换。
 */
export async function replaceRelationsForSource(
  db: DatabaseAdapter,
  args: {
    meetingId: string | null;
    layer: RelationLayer;
    promptVersion: string;
    runId?: string | null;
    relations: RelationInput[];
  },
): Promise<ReplaceResult> {
  const out: ReplaceResult = { written: 0, retracted: 0, skippedHuman: 0, skippedRejected: 0 };
  const stage = stageOf(args.promptVersion);
  const existing = await db.query(
    `SELECT id, src_type, src_id, dst_type, dst_id, rel, meeting_id, created_by, status, prompt_version
       FROM mn_relations
      WHERE meeting_id IS NOT DISTINCT FROM $1::uuid
        AND layer = $2`,
    [args.meetingId, args.layer],
  );
  const byKey = new Map<string, any>();
  for (const row of existing.rows ?? []) byKey.set(rowKey(row), row);

  const kept = new Set<string>();
  const seen = new Set<string>();
  for (const r of args.relations) {
    const input: RelationInput = {
      ...r,
      meetingId: args.meetingId,
      layer: args.layer,
      createdBy: 'llm',
      promptVersion: args.promptVersion,
      runId: args.runId ?? r.runId ?? null,
    };
    const key = relationKey(input);
    if (seen.has(key)) continue;
    seen.add(key);
    const old = byKey.get(key);
    if (old?.created_by === 'human') {
      out.skippedHuman += 1;
      continue;
    }
    if (old?.status === 'rejected') {
      out.skippedRejected += 1;
      continue;
    }
    await upsertRelation(db, input);
    kept.add(key);
    out.written += 1;
  }

  const stale = (existing.rows ?? [])
    .filter(
      (row: any) =>
        row.created_by === 'llm' &&
        (row.status === 'active' || row.status === 'proposed') &&
        stageOf(row.prompt_version) === stage &&
        !kept.has(rowKey(row)),
    )
    .map((row: any) => String(row.id));
  if (stale.length > 0) {
    await db.query(
      `UPDATE mn_relations SET status = 'retracted', updated_at = NOW()
        WHERE id = ANY($1::uuid[])`,
      [stale],
    );
    out.retracted = stale.length;
  }
  return out;
}

export interface RelationRow {
  id: string;
  workspace_id: string;
  src_type: string;
  src_id: string;
  dst_type: string;
  dst_id: string;
  rel: string;
  layer: RelationLayer;
  meeting_id: string | null;
  meeting_date: string | null;
  evidence: unknown;
  attrs: Record<string, unknown>;
  confidence: number | null;
  created_by: RelationCreator;
  status: RelationStatus;
}

export async function queryByEndpoint(
  db: DatabaseAdapter,
  endpoint: { type: string; id: string },
  opts: { direction?: 'out' | 'in' | 'both'; rels?: string[]; statuses?: RelationStatus[] } = {},
): Promise<RelationRow[]> {
  const direction = opts.direction ?? 'both';
  const out = `(src_type = $1 AND src_id = $2::uuid)`;
  const inn = `(dst_type = $1 AND dst_id = $2::uuid)`;
  const where = direction === 'out' ? out : direction === 'in' ? inn : `(${out} OR ${inn})`;
  const params: unknown[] = [endpoint.type, endpoint.id, opts.statuses ?? ['active', 'proposed']];
  let relClause = '';
  if (opts.rels && opts.rels.length > 0) {
    params.push(opts.rels);
    relClause = ` AND rel = ANY($4::text[])`;
  }
  const r = await db.query(
    `SELECT id, workspace_id, src_type, src_id, dst_type, dst_id, rel, layer, meeting_id, meeting_date,
            evidence, attrs, confidence, created_by, status
       FROM mn_relations
      WHERE ${where}
        AND status = ANY($3::text[])${relClause}
      ORDER BY meeting_date NULLS LAST, created_at`,
    params,
  );
  return r.rows as RelationRow[];
}

/** 端点节点被 retracted：把 llm / rule 边一并标 retracted，返回受影响行数 */
export async function cascadeRetractForEndpoints(
  db: DatabaseAdapter,
  nodeType: string,
  ids: string[],
): Promise<number> {
  if (!ids || ids.length === 0) return 0;
  const r = await db.query(
    `UPDATE mn_relations SET status = 'retracted', updated_at = NOW()
      WHERE ((src_type = $1 AND src_id = ANY($2::uuid[])) OR (dst_type = $1 AND dst_id = ANY($2::uuid[])))
        AND created_by <> 'human'
        AND status IN ('active','proposed')`,
    [nodeType, ids],
  );
  return Number((r as { rowCount?: number }).rowCount ?? 0);
}

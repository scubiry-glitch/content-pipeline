// api/src/kernel/egress/gate.ts
// 统一外发门禁与保密分级校验（ADR-006 P3.2）
// 所有外发通道（飞书推送、Markdown 导出、外部 Webhook）必须经此门禁：
//   - 保密级别：public < internal < secret（默认 internal）
//   - secret 内容无人工二次确认（humanConfirmed + confirmedBy）一律拦截，并写 kernel_egress_audit 审计日志

import { createHash } from 'node:crypto';

export type ConfidentialityLevel = 'public' | 'internal' | 'secret';
export type EgressChannel = 'feishu' | 'markdown_export' | 'webhook' | 'infographic' | 'moment_writing' | 'document_enrichment';
export type EgressDecision = 'allowed' | 'blocked' | 'confirmed_allowed';

export interface EgressDbLike {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

export interface EgressItem {
  id: string;
  confidentiality?: ConfidentialityLevel | string | null;
  label?: string;
}

export interface EgressCheckRequest {
  workspaceId: string;
  channel: EgressChannel;
  destination?: string | null;
  items: EgressItem[];
  payloadSummary: string;
  actorId?: string | null;
  humanConfirmed?: boolean;
  confirmedBy?: string | null;
  confirmationReason?: string | null;
}

export interface EgressCheckResult {
  allowed: boolean;
  decision: EgressDecision;
  highestConfidentiality: ConfidentialityLevel;
  requiresHumanConfirmation: boolean;
  secretItemIds: string[];
  auditId: string | null;
  payloadHash: string;
  reason: string;
}

export interface EgressAuditRow {
  id: string;
  workspaceId: string;
  channel: string;
  destination: string | null;
  highestConfidentiality: ConfidentialityLevel;
  decision: EgressDecision;
  humanConfirmed: boolean;
  confirmedBy: string | null;
  actorId: string | null;
  itemIds: string[];
  payloadHash: string;
  reason: string | null;
  createdAt: string;
}

const RANK: Record<ConfidentialityLevel, number> = {
  public: 0,
  internal: 1,
  secret: 2,
};

export function normalizeConfidentialityLevel(v: unknown): ConfidentialityLevel {
  if (v === 'public' || v === 'internal' || v === 'secret') return v;
  return 'internal';
}

export function highestConfidentialityOf(items: ReadonlyArray<EgressItem>): {
  level: ConfidentialityLevel;
  secretItemIds: string[];
} {
  if (!items || items.length === 0) {
    return { level: 'internal', secretItemIds: [] };
  }
  let best: ConfidentialityLevel = 'public';
  const secretItemIds: string[] = [];
  for (const it of items) {
    const lv = normalizeConfidentialityLevel(it.confidentiality);
    if (RANK[lv] > RANK[best]) best = lv;
    if (lv === 'secret' && it.id) secretItemIds.push(String(it.id));
  }
  return { level: best, secretItemIds };
}

export class EgressBlockedError extends Error {
  public readonly code = 'EGRESS_SECRET_CONFIRMATION_REQUIRED';
  public readonly statusCode = 403;
  public readonly gate: EgressCheckResult;

  constructor(gate: EgressCheckResult) {
    super(gate.reason);
    this.name = 'EgressBlockedError';
    this.gate = gate;
  }
}

export function egressPayloadHash(req: Pick<EgressCheckRequest, 'channel' | 'destination' | 'payloadSummary'>) {
  return createHash('sha256').update(`${req.channel}|${req.destination ?? ''}|${req.payloadSummary}`).digest('hex');
}

export async function evaluateEgressGate(
  db: EgressDbLike,
  req: EgressCheckRequest,
  audit: { confirmationFor?: string; blockReason?: string } = {},
): Promise<EgressCheckResult> {
  const { level, secretItemIds } = highestConfidentialityOf(req.items);
  const confirmedBy = (req.confirmedBy ?? '').trim() || null;
  const hasHumanConfirm = Boolean(req.humanConfirmed && confirmedBy);
  const payloadHash = egressPayloadHash(req);
  const itemIds = Array.from(new Set((req.items ?? []).map((i) => String(i.id)).filter(Boolean)));

  let decision: EgressDecision;
  let allowed: boolean;
  let requiresHumanConfirmation = false;
  let reason: string;

  if (audit.blockReason) {
    decision = 'blocked';
    allowed = false;
    requiresHumanConfirmation = false;
    reason = audit.blockReason;
  } else if (level === 'secret' && !hasHumanConfirm) {
    decision = 'blocked';
    allowed = false;
    requiresHumanConfirmation = true;
    reason = `包含 ${secretItemIds.length} 条 secret 级别内容，外发至 ${req.channel} 必须经人工二次确认`;
  } else if (level === 'secret' && hasHumanConfirm) {
    decision = 'confirmed_allowed';
    allowed = true;
    reason = req.confirmationReason
      ? `人工二次确认放行（${confirmedBy}）：${req.confirmationReason}`
      : `人工二次确认放行（${confirmedBy}）`;
  } else {
    decision = 'allowed';
    allowed = true;
    reason = `最高保密级别为 ${level}，自动放行`;
  }

  if (decision === 'confirmed_allowed' && audit.confirmationFor) reason = '[' + audit.confirmationFor + '] ' + reason;

  let auditId: string | null = null;
  const res = await db.query(
    `INSERT INTO kernel_egress_audit
       (workspace_id, channel, destination, highest_confidentiality, decision,
        human_confirmed, confirmed_by, actor_id, item_ids, payload_hash, reason)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10, $11)
     RETURNING id::text AS id`,
    [
      req.workspaceId,
      req.channel,
      req.destination ? String(req.destination).slice(0, 200) : null,
      level,
      decision,
      hasHumanConfirm,
      confirmedBy,
      req.actorId ?? null,
      itemIds,
      payloadHash,
      reason,
    ],
  );
  auditId = res.rows?.[0]?.id ? String(res.rows[0].id) : null;

  return {
    allowed,
    decision,
    highestConfidentiality: level,
    requiresHumanConfirmation,
    secretItemIds,
    auditId,
    payloadHash,
    reason,
  };
}

/**
 * 统一门禁执行包装器：所有外发动作必须先过门禁；被拦截时直接抛出 EgressBlockedError，不调用 executor。
 */
export async function enforceEgressGate<T>(
  db: EgressDbLike,
  req: EgressCheckRequest,
  executor: (gate: EgressCheckResult) => Promise<T>,
): Promise<{ gate: EgressCheckResult; result: T }> {
  const gate = await evaluateEgressGate(db, req);
  if (!gate.allowed) {
    throw new EgressBlockedError(gate);
  }
  const result = await executor(gate);
  return { gate, result };
}

export async function listEgressAudit(
  db: EgressDbLike,
  workspaceId: string,
  limit = 30,
): Promise<EgressAuditRow[]> {
  const n = Math.min(Math.max(1, Math.floor(limit)), 100);
  const res = await db.query(
    `SELECT id::text AS id, workspace_id::text AS workspace_id, channel, destination,
            highest_confidentiality, decision, human_confirmed, confirmed_by, actor_id,
            item_ids, payload_hash, reason, created_at
       FROM kernel_egress_audit
      WHERE workspace_id = $1::uuid
      ORDER BY created_at DESC
      LIMIT $2`,
    [workspaceId, n],
  );
  return (res.rows ?? []).map((r: any) => ({
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    channel: String(r.channel),
    destination: r.destination ?? null,
    highestConfidentiality: normalizeConfidentialityLevel(r.highest_confidentiality),
    decision: r.decision as EgressDecision,
    humanConfirmed: Boolean(r.human_confirmed),
    confirmedBy: r.confirmed_by ?? null,
    actorId: r.actor_id ?? null,
    itemIds: Array.isArray(r.item_ids) ? r.item_ids.map(String) : [],
    payloadHash: String(r.payload_hash ?? ''),
    reason: r.reason ?? null,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

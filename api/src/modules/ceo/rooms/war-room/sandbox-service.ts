// War Room · Sandbox 兵棋推演服务
//
// listSandboxRuns / getSandboxRun / startSandboxRun
//   - list/get 直接读 ceo_sandbox_runs
//   - start 入队一个 mn_runs(module='ceo', axis='g3') 异步生成决策树 + evaluation
//     · 入队前先把 status 置 running
//     · run handler (handleG3) 完成后回填 branches / evaluation / generated_run_id / completed_at

import { randomUUID } from 'node:crypto';
import type { CeoEngineDeps } from '../../types.js';
import { resolveTargetWorker } from '../../../run-routing/index.js';
import { wsFilterClause } from '../../shared/wsFilter.js';

export type SandboxStatus = 'pending' | 'running' | 'completed' | 'failed' | 'archived';

export interface SandboxRun {
  id: string;
  scope_id: string | null;
  topic_text: string;
  source_spark_id: string | null;
  status: SandboxStatus;
  branches: unknown;
  evaluation: unknown;
  generated_run_id: string | null;
  created_by: string | null;
  created_at: string;
  completed_at: string | null;
}

export async function listSandboxRuns(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { scopeIds?: string[]; status?: SandboxStatus; limit?: number },
): Promise<{ items: SandboxRun[]; total: number }> {
  const limit = Math.max(1, Math.min(filter.limit ?? 50, 200));
  const r = await deps.db.query(
    `SELECT id::text, scope_id::text, topic_text, source_spark_id::text, status,
            branches, evaluation, generated_run_id, created_by,
            created_at, completed_at
       FROM ceo_sandbox_runs
      WHERE ($1::uuid[] IS NULL OR scope_id = ANY($1::uuid[]))
        AND ($2::text IS NULL OR status = $2)
        AND status <> 'archived'
        AND ${wsFilterClause(4)}
      ORDER BY created_at DESC
      LIMIT $3`,
    [
      filter.scopeIds && filter.scopeIds.length > 0 ? filter.scopeIds : null,
      filter.status ?? null,
      limit,
      workspaceId,
    ],
  );
  return {
    items: r.rows.map(coerceRow),
    total: r.rows.length,
  };
}

export async function getSandboxRun(
  deps: CeoEngineDeps,
  id: string,
): Promise<SandboxRun | null> {
  const r = await deps.db.query(
    `SELECT id::text, scope_id::text, topic_text, source_spark_id::text, status,
            branches, evaluation, generated_run_id, created_by,
            created_at, completed_at
       FROM ceo_sandbox_runs WHERE id = $1::uuid LIMIT 1`,
    [id],
  );
  return r.rows[0] ? coerceRow(r.rows[0]) : null;
}

/**
 * 创建一条新的 sandbox run（status=pending） + 入队 g3 任务
 */
export async function createSandboxRun(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  payload: {
    topicText: string;
    scopeId?: string | null;
    sourceSparkId?: string | null;
    seedBranches?: unknown;
    createdBy?: string;
  },
): Promise<SandboxRun> {
  if (!workspaceId) throw new Error('workspace required for write');
  const id = randomUUID();
  await deps.db.query(
    `INSERT INTO ceo_sandbox_runs (id, scope_id, topic_text, source_spark_id, status, branches, created_by, workspace_id)
     VALUES ($1::uuid, $2::uuid, $3, $4::uuid, 'pending', $5::jsonb, $6, $7)`,
    [
      id,
      payload.scopeId ?? null,
      payload.topicText,
      payload.sourceSparkId ?? null,
      JSON.stringify(payload.seedBranches ?? []),
      payload.createdBy ?? 'system',
      workspaceId,
    ],
  );
  const created = await getSandboxRun(deps, id);
  if (!created) throw new Error('Failed to create sandbox run');
  return created;
}

/**
 * 启动推演：把 sandbox 标 running，入队 g3 LLM 任务
 * 返回 { sandboxId, runId }，前端用 runId 接 SSE 进度
 */
export async function startSandboxRun(
  deps: CeoEngineDeps,
  sandboxId: string,
): Promise<{ sandboxId: string; runId: string }> {
  const sandbox = await getSandboxRun(deps, sandboxId);
  if (!sandbox) throw new Error('Sandbox not found');
  const worker = await resolveTargetWorker(deps.db, { module: 'ceo', axis: 'warroom-sandbox', scopeId: sandbox.scope_id, model: null, workerHint: null });
  const runId = randomUUID();
  const started = await deps.db.query(
    `WITH claimed AS (
       UPDATE ceo_sandbox_runs SET status = 'running', generated_run_id = $2::text
        WHERE id = $1::uuid AND status IN ('pending','completed','failed')
        RETURNING workspace_id, scope_id
     ) INSERT INTO mn_runs (id,module,axis,scope_kind,scope_id,workspace_id,state,triggered_by,preset,sub_dims,metadata,target_worker)
       SELECT $2::uuid,'ceo','warroom-sandbox',CASE WHEN scope_id IS NULL THEN 'library' ELSE 'project' END,
              scope_id,workspace_id,'queued','manual','lite','{}',jsonb_build_object('sandboxId',$1::text),$3
         FROM claimed RETURNING id`, [sandboxId, runId, worker]);
  if (started.rows.length) return { sandboxId, runId };
  const current = await getSandboxRun(deps, sandboxId);
  if (current?.status === 'running' && current.generated_run_id) return { sandboxId, runId: current.generated_run_id };
  throw new Error('当前状态无法启动推演');

}

/**
 * 推演完成回填 — 由 run handler (handleG3 sandbox 分支) 调用
 */
export async function completeSandboxRun(
  deps: CeoEngineDeps,
  sandboxId: string,
  result: { branches: unknown; evaluation: unknown },
): Promise<void> {
  await deps.db.query(
    `UPDATE ceo_sandbox_runs
        SET status = 'completed',
            branches = $1::jsonb,
            evaluation = $2::jsonb,
            completed_at = NOW()
      WHERE id = $3::uuid`,
    [JSON.stringify(result.branches), JSON.stringify(result.evaluation), sandboxId],
  );
}

export async function failSandboxRun(
  deps: CeoEngineDeps,
  sandboxId: string,
): Promise<void> {
  await deps.db.query(
    `UPDATE ceo_sandbox_runs SET status = 'failed' WHERE id = $1::uuid`,
    [sandboxId],
  );
}

/**
 * 归档（软删除）一条 sandbox run，从列表隐藏。
 */
export async function archiveSandboxRun(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  sandboxId: string,
): Promise<{ archived: boolean }> {
  if (!workspaceId) throw new Error('workspace required for write');
  const r = await deps.db.query(
    `UPDATE ceo_sandbox_runs
        SET status = 'archived'
      WHERE id = $1::uuid
        AND workspace_id = $2::uuid
        AND status <> 'archived'
      RETURNING id::text`,
    [sandboxId, workspaceId],
  );
  return { archived: r.rows.length > 0 };
}

function coerceRow(row: any): SandboxRun {
  const legacyStub = row.status === 'completed' && (/\bstub\b/i.test(JSON.stringify(row.evaluation)) || JSON.stringify(row.branches)?.includes('[stub]'));
  return {
    id: row.id,
    scope_id: row.scope_id ?? null,
    topic_text: row.topic_text,
    source_spark_id: row.source_spark_id ?? null,
    status: legacyStub ? 'failed' : row.status as SandboxStatus,
    branches: legacyStub ? [] : typeof row.branches === 'string' ? JSON.parse(row.branches) : row.branches ?? [],
    evaluation:
      legacyStub || row.evaluation == null
        ? null
        : typeof row.evaluation === 'string'
        ? JSON.parse(row.evaluation)
        : row.evaluation,
    generated_run_id: row.generated_run_id ?? null,
    created_by: row.created_by ?? null,
    created_at:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    completed_at:
      row.completed_at == null
        ? null
        : row.completed_at instanceof Date
        ? row.completed_at.toISOString()
        : String(row.completed_at),
  };
}

// runs/cpFallback.ts — 策略自动选中的 cp（claude-cli）失败后改跑一次 staged
//
// 只对 metadata.modeDecision.auto=true 的 run 生效（手动指定 cp 的保持原有行为：
// inner JSON 连续失败 2 次才降级 api-oneshot）。不区分失败原因：超时 / 输出坏 / 网关错误都兜底，
// 保证自动选择的会议最终有结果。MN_AUTO_CP_FALLBACK=0 关闭。

import type { EnqueueRunRequest, RunMode } from '../types.js';

export interface CpFallbackDeps {
  db: { query(sql: string, params?: any[]): Promise<{ rows: any[] }> };
  enqueue(req: EnqueueRunRequest): Promise<{ ok: boolean; runId?: string; reason?: string }>;
}

export interface CpFallbackArgs {
  runId: string;
  mode: RunMode | string | undefined;
  scope: { kind: string; id?: string | null };
  axis: any;
  preset?: any;
  expertRoles?: any;
  error: string;
}

export type CpFallbackResult =
  | { enqueued: true; runId: string }
  | { enqueued: false; reason: 'disabled' | 'not-cp' | 'not-meeting' | 'not-auto' | 'staged-active' | 'enqueue-rejected' };

export async function autoCpFallbackToStaged(
  deps: CpFallbackDeps,
  args: CpFallbackArgs,
  env: NodeJS.ProcessEnv = process.env,
): Promise<CpFallbackResult> {
  if (String(env.MN_AUTO_CP_FALLBACK ?? '').trim() === '0') return { enqueued: false, reason: 'disabled' };
  if (args.mode !== 'claude-cli') return { enqueued: false, reason: 'not-cp' };
  if (args.scope.kind !== 'meeting' || !args.scope.id) return { enqueued: false, reason: 'not-meeting' };

  const r = await deps.db.query(`SELECT metadata FROM mn_runs WHERE id = $1`, [args.runId]);
  const decision = r.rows[0]?.metadata?.modeDecision;
  if (!decision?.auto) return { enqueued: false, reason: 'not-auto' };

  const active = await deps.db.query(
    `SELECT 1 FROM mn_runs
      WHERE scope_kind = 'meeting' AND scope_id::text = $1
        AND metadata->>'mode' = 'staged' AND state IN ('queued', 'running')
      LIMIT 1`,
    [args.scope.id],
  );
  if ((active.rows?.length ?? 0) > 0) return { enqueued: false, reason: 'staged-active' };

  const fb = await deps.enqueue({
    scope: args.scope as any,
    axis: args.axis,
    preset: args.preset,
    triggeredBy: 'cascade',
    parentRunId: args.runId,
    expertRoles: args.expertRoles ?? undefined,
    mode: 'staged',
    modeDecision: {
      mode: 'staged',
      important: !!decision.important,
      importanceSource: decision.importanceSource === 'manual' ? 'manual' : 'auto',
      auto: true,
      reason: `cp 失败兜底（${String(args.error).slice(0, 120)}）；原依据：${decision.reason ?? ''}`,
    },
  });
  if (!fb.ok || !fb.runId) return { enqueued: false, reason: 'enqueue-rejected' };

  await deps.db.query(
    `UPDATE mn_runs SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
       'fallback', jsonb_build_object('mode', 'staged', 'runId', $2::text, 'at', NOW()::text, 'reason', 'auto cp failed')
     ) WHERE id = $1`,
    [args.runId, fb.runId],
  );
  return { enqueued: true, runId: fb.runId };
}

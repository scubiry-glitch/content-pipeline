// runs/runEngineHelpers.ts — RunEngine 的纯函数辅助（入参校验 / scope 规范化 / 行映射 / preset 默认策略）
// 从 runEngine.ts 拆出（ADR-006 P0.9 巨型文件护栏），行为不变。

import type { Preset, RunRecord, RunTrigger, ScopeRef } from '../types.js';
import type { ExpertRoleAssignment } from './expertProfileLoader.js';

const RUN_TRIGGERS = new Set<RunTrigger>(['auto', 'manual', 'schedule', 'cascade']);
const PRESETS = new Set<Preset>(['lite', 'standard', 'max']);
/** mn_runs.scope_id 为 UUID；前端可能传 ref 或非 UUID 占位符，非法则置空避免 INSERT 失败 */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function coerceRunTrigger(v: unknown): RunTrigger {
  return typeof v === 'string' && RUN_TRIGGERS.has(v as RunTrigger) ? (v as RunTrigger) : 'manual';
}

export function coercePreset(v: unknown): Preset | undefined {
  return typeof v === 'string' && PRESETS.has(v as Preset) ? (v as Preset) : undefined;
}

/**
 * preset → 默认装饰器栈：当 meetingKindStrategyMap 没匹配上（如 workshop / general）
 * 时回退到 preset 提供的合理默认值。否则会出现"用户选了 standard 但 strategy=null、
 * 装饰器栈为空"的退化 — UI 上显示深度模式，实际生成跟 lite 没区别。
 *
 * 与 services/expert-application/presets.ts 的 PRESET_COMBOS 主旋律保持一致，
 * 但提取成单一字符串（meeting-notes 侧只用单一 strategySpec，不按 task type 切分）。
 */
export const PRESET_DEFAULT_STRATEGY: Record<Preset, string> = {
  lite: 'failure_check|emm_iterative|signature_style|single',
  standard:
    'failure_check|emm_iterative|rubric_anchored_output|calibrated_confidence|signature_style|debate',
  max:
    'failure_check|emm_iterative|evidence_anchored|rubric_anchored_output|track_record_verify|signature_style|mental_model_rotation',
};

/** 校验 expertRoles：仅保留 people/projects/knowledge 三个角色 + 字符串 id */
export function sanitizeExpertRoles(raw: unknown): ExpertRoleAssignment | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const allowed = ['people', 'projects', 'knowledge'] as const;
  const cleaned: ExpertRoleAssignment = {};
  let any = false;
  for (const role of allowed) {
    const ids = (raw as Record<string, unknown>)[role];
    if (Array.isArray(ids)) {
      const filtered = ids.filter((x): x is string => typeof x === 'string' && x.length > 0);
      if (filtered.length > 0) {
        cleaned[role] = filtered;
        any = true;
      }
    }
  }
  return any ? cleaned : undefined;
}

/** 兼容 scope.ref；非 UUID 的 id/ref 不写入 scope_id（DB 列为 UUID） */
export function normalizeScopeForDb(scope: ScopeRef & { ref?: unknown }): ScopeRef {
  const raw = scope.id ?? (typeof scope.ref === 'string' ? scope.ref : undefined);
  let id: string | undefined =
    typeof raw === 'string' && raw.length > 0 && UUID_RE.test(raw) ? raw : undefined;
  return { kind: scope.kind, id };
}

export function mapRun(row: Record<string, any>): RunRecord {
  const meta = row.metadata ?? {};
  const inputTokens = Number(meta.inputTokens ?? 0);
  const outputTokens = Number(meta.outputTokens ?? 0);
  return {
    id: row.id,
    scope: { kind: row.scope_kind, id: row.scope_id ?? undefined },
    axis: row.axis,
    subDims: row.sub_dims ?? [],
    preset: row.preset,
    strategy: row.strategy_spec,
    state: row.state,
    triggeredBy: row.triggered_by,
    parentRunId: row.parent_run_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    costTokens: row.cost_tokens ?? 0,
    costMs: row.cost_ms ?? 0,
    progressPct: Number(row.progress_pct ?? 0),
    errorMessage: row.error_message,
    metadata: meta,
    // Phase 15.6 surfaces — frontend reads these directly
    tokens: { input: inputTokens, output: outputTokens },
    currentStep: typeof meta.currentStep === 'string' ? meta.currentStep : null,
    currentStepKey: typeof meta.currentStepKey === 'string' ? meta.currentStepKey : null,
    llmCalls: Number(meta.llmCalls ?? 0),
    // Phase 15.8 — surface dispatchPlan / decorators / synthesis / render so
    // 前端 GenerationCenter / NewMeeting 不必再去解析 metadata jsonb
    surfaces: {
      dispatchPlan: meta.dispatchPlan ?? null,
      decorators: meta.decorators ?? null,
      synthesis: meta.synthesis ?? null,
      render: meta.render ?? null,
      axisStats: meta.axisStats ?? null,
    },
  };
}

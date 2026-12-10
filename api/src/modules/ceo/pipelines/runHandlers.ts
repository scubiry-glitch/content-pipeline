// CEO 房间及生成中心的任务入口。
import { z } from 'zod';
import type { CeoEngineDeps, CeoLLMInvokeResult } from '../types.js';
import { computeAlignmentScore } from '../rooms/compass/aggregator.js';
import { computeForwardPct } from '../rooms/boardroom/aggregator.js';
import { computeCoordScore } from '../rooms/tower/aggregator.js';
import { computeFormationHealth } from '../rooms/war-room/aggregator.js';
import { computeCoverage } from '../rooms/situation/aggregator.js';
import { computeWeeklyRoi } from '../rooms/balcony/aggregator.js';
import { PROMPT_HANDLERS } from './promptHandlers.js';
import { PROMPTS, loadPromptCtx } from '../prompts/index.js';
import { clearCeoL4Dirty, roomOfAxis } from '../l4/dirty.js';
import {
  extractAxisFingerprint,
  getStoredL4MemberHash,
  saveL4Fingerprint,
  type L4Fingerprint,
} from '../l4/incremental.js';
import { runSayDoAudit } from '../rooms/compass/sayDoRun.js';
import { runBlindspotRadar } from '../rooms/situation/blindspotRun.js';
import { runDelayShape } from '../rooms/tower/delayShapeRun.js';
import { runPremortem } from '../rooms/war-room/premortemRun.js';
import { runConsistencyCheck } from '../rooms/boardroom/consistencyRun.js';
import { runThreeQuestions } from '../rooms/balcony/threeQuestionsRun.js';

export type CeoAxis = 'g1' | 'g2' | 'g3' | 'g4' | 'g5';

/**
 * Brain `$cost_window` 依赖 mn_runs.cost_tokens / cost_ms 真实增长。
 * 每个 LLM 调用后调一次：累加 token + duration，把 metadata.llmCalls/llmProvider 写上。
 */
function inferProvider(model?: string): string {
  if (!model) return 'unknown';
  const m = model.toLowerCase();
  if (m.includes('claude')) return 'claude';
  if (m.includes('kimi') || m.includes('moonshot')) return 'kimi';
  if (m.includes('gpt') || m.includes('o1') || m.includes('openai')) return 'openai';
  return model;
}

async function recordLlmCost(
  deps: CeoEngineDeps,
  runId: string,
  result: CeoLLMInvokeResult,
): Promise<void> {
  const tokens = (result.tokensIn ?? 0) + (result.tokensOut ?? 0);
  const provider = inferProvider(result.model);
  try {
    await deps.db.query(
      `UPDATE mn_runs
          SET cost_tokens = COALESCE(cost_tokens, 0) + $2::int,
              cost_ms     = COALESCE(cost_ms, 0) + $3::int,
              metadata    = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
                'llmCalls', COALESCE((metadata->>'llmCalls')::int, 0) + 1,
                'llmProvider', $4::text,
                'llmModel', $5::text
              )
        WHERE id = $1::uuid`,
      [runId, tokens, result.durationMs ?? 0, provider, result.model ?? null],
    );
  } catch (e) {
    console.warn('[recordLlmCost] failed:', (e as Error).message);
  }
}

export interface CeoRunRow {
  id: string;
  axis: CeoAxis | string;
  scope_kind: string;
  scope_id: string | null;
  /** mn_runs.workspace_id — 用于 scope_id 为 null 时给 ceo_* INSERT 兜底 ws */
  workspace_id: string | null;
  metadata: Record<string, unknown> | null;
}

/** 房间标志功能的运行参数：metadata.force 强制重跑（无视 memberHash），metadata.weeks 覆盖取数窗口（周数，默认 12） */
/**
 * 房间功能（P5-1..6）的 run* 直接调 deps.llm.invoke，过去没记成本（ADR-007 G4.3 缺口 C2）。
 * 在派发处给它们一个"每次 invoke 后 recordLlmCost"的 llm，房间代码不用改，新加的调用也自动记。
 */
export function withCostRecording(deps: CeoEngineDeps, runId: string): CeoEngineDeps {
  const llm = deps.llm;
  if (!llm) return deps;
  return {
    ...deps,
    llm: {
      isAvailable: () => llm.isAvailable(),
      invoke: async (input) => {
        const result = await llm.invoke(input);
        await recordLlmCost(deps, runId, result);
        return result;
      },
    },
  };
}

function roomFeatureOpts(run: CeoRunRow): { runId: string; force: boolean; weeks?: number } {
  return {
    runId: run.id,
    force: run.metadata?.force === true,
    weeks: typeof run.metadata?.weeks === 'number' && Number.isFinite(run.metadata.weeks) && run.metadata.weeks > 0
      ? run.metadata.weeks
      : undefined,
  };
}

/** g5 — 棱镜聚合：规则计算，写 ceo_prisms (周快照) */
async function handleG5(deps: CeoEngineDeps, run: CeoRunRow): Promise<{ ok: boolean; result: any }> {
  const scopeId = run.scope_id ?? null;
  const [alignment, forward, coord, team, ext, self] = await Promise.all([
    computeAlignmentScore(deps, run.workspace_id, scopeId ? [scopeId] : undefined),
    computeForwardPct(deps, run.workspace_id, scopeId ? [scopeId] : undefined),
    computeCoordScore(deps, run.workspace_id, scopeId ?? undefined),
    computeFormationHealth(deps, run.workspace_id, scopeId ?? undefined),
    computeCoverage(deps, run.workspace_id, scopeId ?? undefined).then((c) => c.covered / Math.max(c.total, 1)),
    computeWeeklyRoi(deps, undefined, run.workspace_id),
  ]);

  // 写 ceo_prisms
  // scope_id 为 null 时, inherit_ws_from_scope trigger 不会触发 → 显式带 mn_runs.workspace_id
  const r = await deps.db.query(
    `INSERT INTO ceo_prisms
      (scope_id, week_start, alignment, board_score, coord, team, ext, self, computed_at, metadata, workspace_id)
     VALUES ($1, DATE_TRUNC('week', NOW())::date, $2, $3, $4, $5, $6, $7, NOW(), $8::jsonb, $9::uuid)
     ON CONFLICT (scope_id, week_start) DO UPDATE
       SET alignment = EXCLUDED.alignment,
           board_score = EXCLUDED.board_score,
           coord = EXCLUDED.coord,
           team = EXCLUDED.team,
           ext = EXCLUDED.ext,
           self = EXCLUDED.self,
           computed_at = NOW(),
           metadata = EXCLUDED.metadata
     RETURNING id::text, week_start`,
    [
      scopeId,
      alignment,
      forward,
      coord,
      team,
      ext,
      self,
      JSON.stringify({
        ranBy: 'g5-prism-aggregator',
        runId: run.id,
        calibration: {
          coord: '0.5×责任清晰度 + 0.5×承诺健康度(1−slipped占比)；无活跃承诺=null',
          self: 'deep_focus/target，150% 达标=满分；仅认 7 天内的 ceo_time_roi',
        },
      }),
      run.workspace_id,
    ],
  );

  return {
    ok: true,
    result: {
      prismId: r.rows[0]?.id,
      weekStart: r.rows[0]?.week_start,
      scores: { direction: alignment, board: forward, coord, team, ext, self },
    },
  };
}

/**
 * g3 sandbox — 兵棋推演分支：基于 topic_text 生成决策树 + evaluation
 *   输出: 更新 ceo_sandbox_runs (branches, evaluation, status='completed')
 */
async function handleG3Sandbox(
  deps: CeoEngineDeps,
  run: CeoRunRow,
): Promise<{ ok: boolean; result: any }> {
  const sandboxId = run.metadata?.sandboxId;
  try {
    const { rows } = await deps.db.query(
    `SELECT b.topic_text,
            ARRAY(SELECT l.name FROM ceo_strategic_lines l WHERE l.workspace_id=b.workspace_id AND l.status='active'
                    AND (b.scope_id IS NULL OR l.scope_id=b.scope_id) ORDER BY l.updated_at DESC,l.id LIMIT 5) AS lines,
            ARRAY(SELECT s.headline FROM ceo_war_room_sparks s WHERE s.workspace_id=b.workspace_id
                    AND (b.scope_id IS NULL OR s.scope_id=b.scope_id) AND (b.source_spark_id IS NULL OR s.id=b.source_spark_id)
                    ORDER BY s.created_at DESC,s.id LIMIT 3) AS signals
       FROM ceo_sandbox_runs b WHERE b.id=$1::uuid AND b.workspace_id=$2::uuid
       AND b.status='running' AND b.generated_run_id=$3`, [sandboxId, run.workspace_id, run.id]);
    if (!rows[0]) throw new Error('推演不存在或已被替换');
    if (!deps.llm?.isAvailable()) throw new Error('推演模型尚未配置');
    const option = z.object({ id: z.string().min(1), label: z.string().min(1), confidence: z.number().min(0).max(1), expected: z.string().min(1) });
    const schema = z.object({
      options: z.array(option).min(2).max(5),
      evaluation: z.object({ recommendedPath: z.string(), recommendedLabel: z.string().min(1),
        riskScore: z.number().min(0).max(1), expectedReversibility: z.enum(['low','medium','high']), summaryMd: z.string().min(1) }),
    });
    const result = await deps.llm.invoke({
      system: '你是企业经营决策助理。根据输入主题，给出三个可比较的经营方案，列明假设与风险。不要虚构已发生的结果。仅输出 JSON，格式为 {"options":[{"id":"a","label":"方案","confidence":0.6,"expected":"预期和前提"}],"evaluation":{"recommendedPath":"a","recommendedLabel":"方案","riskScore":0.5,"expectedReversibility":"medium","summaryMd":"选择依据与不确定性"}}。recommendedPath 必须是一个 option id。',
      prompt: JSON.stringify({ 经营主题: rows[0].topic_text, 战略线: rows[0].lines, 作战室记录: rows[0].signals }), responseFormat: 'json', maxTokens: 2200, taskTag: 'g3-sandbox',
    });
    await recordLlmCost(deps, run.id, result);
    const { options, evaluation } = schema.parse(JSON.parse(result.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')));
    const recommended = options.find(o => o.id === evaluation.recommendedPath);
    if (!recommended || new Set(options.map(o => o.id)).size !== options.length) throw new Error('推演返回了无效的方案引用，请重试');
    const branches = [{ id: 'root', label: rows[0].topic_text, options }];
    const saved = await deps.db.query(
      `UPDATE ceo_sandbox_runs SET status='completed', branches=$1::jsonb, evaluation=$2::jsonb, completed_at=NOW()
        WHERE id=$3::uuid AND workspace_id=$4::uuid AND generated_run_id=$5 AND status='running' RETURNING id`,
      [JSON.stringify(branches), JSON.stringify({ ...evaluation, recommendedLabel: recommended.label }), sandboxId, run.workspace_id, run.id]);
    if (!saved.rows.length) throw new Error('推演已取消或已被替换');
    return { ok: true, result: { mode: 'llm', sandboxId, optionsCount: options.length } };
  } catch (error) {
    await deps.db.query(`UPDATE ceo_sandbox_runs SET status='failed' WHERE id=$1::uuid AND workspace_id=$2::uuid AND generated_run_id=$3 AND status='running'`, [sandboxId, run.workspace_id, run.id]);
    throw error;
  }
}

async function handleG3(deps: CeoEngineDeps, run: CeoRunRow) {
  if (run.metadata?.kind === 'g3-sandbox') return handleG3Sandbox(deps, run);
  const briefId = run.metadata?.briefId ?? null;
  const { rows } = await deps.db.query(
    `SELECT d.name, c.topic
       FROM ceo_director_concerns c JOIN ceo_directors d ON d.id=c.director_id AND d.workspace_id=c.workspace_id
      WHERE c.workspace_id=$1::uuid AND c.status='pending' AND ($2::uuid IS NULL OR EXISTS (
         SELECT 1 FROM mn_scope_members sm WHERE sm.workspace_id=c.workspace_id AND sm.scope_id=$2::uuid AND sm.meeting_id=c.source_meeting_id))
        AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM ceo_briefs b WHERE b.workspace_id=c.workspace_id AND b.id=$3::uuid))
      ORDER BY c.raised_count DESC,c.id LIMIT 5`, [run.workspace_id, run.scope_id, briefId]);
  if (!rows.length) return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '请先记录一条本工作区董事尚待回应的关切。' } };
  if (!deps.llm?.isAvailable()) throw new Error('董事会反方演练模型尚未配置');
  const generated = await deps.llm.invoke({
    system: '以输入的首位董事为提问者，根据列出的真实关切，生成质询和回应草稿。仅输出 JSON {"attack":"质询","defense":"回应","strength":0.5}，强度为 0 到 1。',
    prompt: JSON.stringify(rows), responseFormat: 'json', maxTokens: 700, taskTag: 'g3-rebuttal',
  });
  await recordLlmCost(deps, run.id, generated);
  const rehearsal = z.object({ attack: z.string().trim().min(1), defense: z.string().trim().min(1), strength: z.number().min(0).max(1) })
    .parse(JSON.parse(generated.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')));
  const saved = await deps.db.query(
    `INSERT INTO ceo_rebuttal_rehearsals
      (brief_id,scope_id,attacker,attack_text,defense_text,strength_score,generated_run_id,workspace_id)
     VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8::uuid) RETURNING id::text`,
    [briefId, run.scope_id, rows[0].name, rehearsal.attack, rehearsal.defense, rehearsal.strength, run.id, run.workspace_id]);
  return { ok: true, result: { mode: 'llm', rebuttalId: saved.rows[0].id } };
}

async function handleLegacyPrompt(deps: CeoEngineDeps, run: CeoRunRow, axis: 'boardroom-annotation' | 'balcony-prompt' | 'compass-echo') {
  const response = await PROMPT_HANDLERS[axis](deps, { ...run, axis });
  return { ...response, result: response.result ?? null };
}

async function handleG4(deps: CeoEngineDeps, run: CeoRunRow) {
  if (run.metadata?.kind === 'annotations') return handleLegacyPrompt(deps, run, 'boardroom-annotation');
  if (run.metadata?.kind === 'balcony-prompt') return handleLegacyPrompt(deps, run, 'balcony-prompt');
  const response = await handleLegacyPrompt(deps, run, 'compass-echo');
  if (response.result?.ids?.length) response.result.echoId = response.result.ids[0];
  return response;
}

/**
 * g1 ASR & 实体: 不重做，委托给 mn 现有 ingest pipeline
 *   CEO 任务通常没有 audio 文件，需要绑定一个 mn meeting → 触发 mn 的 axis 重算
 *   metadata.targetMeetingId 必填；否则 noop 返回 (避免 silently 失败)
 */
async function handleG1(deps: CeoEngineDeps, run: CeoRunRow): Promise<{ ok: boolean; result: any; error?: string }> {
  const meta = run.metadata ?? {};
  const targetMeetingId = (meta.targetMeetingId as string | undefined) ?? null;
  const targetAxis = (meta.targetAxis as string | undefined) ?? 'all';

  if (!targetMeetingId) {
    return {
      ok: true,
      result: {
        mode: 'noop',
        reason: 'g1 委托模式需要 metadata.targetMeetingId — 当前未提供 (CEO 视角不直接持 audio)',
      },
    };
  }

  // 复用 mn 的 enqueueRun API（方法名必须与 MeetingNotesEngine.enqueueRun 严格对齐）
  const mn = deps.meetingNotes;
  if (!mn?.enqueueRun) {
    return {
      ok: false,
      result: null,
      error: '[g1] mn engine 未注入或未暴露 enqueueRun — 检查 createCeoEngine deps.meetingNotes',
    };
  }

  try {
    const enq = await mn.enqueueRun({
      scope: { kind: 'meeting', id: targetMeetingId },
      axis: targetAxis,
      preset: meta.preset ?? 'standard',
      triggeredBy: 'auto',
      parentRunId: run.id,
    });
    return {
      ok: true,
      result: {
        mode: 'delegated-to-mn',
        delegatedToMnRunId: enq.runId,
        targetMeetingId,
        targetAxis,
      },
    };
  } catch (e) {
    return { ok: false, result: null, error: `[g1] mn.enqueueRun threw: ${(e as Error).message}` };
  }
}

/**
 * 近 N 天判断（v_judgment_reuse：kind = domain，scope 经会议归属；ADR-005 G0.1）。
 * 原查询引用了 mn_judgments 上不存在的 kind / scope_id 列，错误被吞掉后永远为空。
 */
export async function loadRecentJudgments(
  deps: CeoEngineDeps,
  scopeId: string | null,
  workspaceId: string | null,
  days = 30,
): Promise<Array<{ kind: string; text: string }>> {
  try {
    const r = await deps.db.query(
      `SELECT kind, text FROM v_judgment_reuse
        WHERE created_at > NOW() - make_interval(days => $3::int)
          AND ($1::uuid[] IS NULL OR scope_ids && $1::uuid[])
          AND ($2::uuid IS NULL OR workspace_id=$2::uuid)
        ORDER BY created_at DESC
        LIMIT 80`,
      [scopeId ? [scopeId] : null, workspaceId, days],
    );
    return r.rows;
  } catch {
    return [];
  }
}

/**
 * g2 评分 & 信念: LLM 算 5 维 rubric (战略清晰/节奏匹配/沟通透明/流程严谨/回应速度)
 *   输入: 最近 30 天 mn_judgments
 *   输出: 写 ceo_rubric_scores
 */
async function handleG2(deps: CeoEngineDeps, run: CeoRunRow): Promise<{ ok: boolean; result: any }> {
  const RUBRIC_DIMENSIONS = ['战略清晰', '节奏匹配', '沟通透明', '流程严谨', '回应速度'];
  const stakeholderId = ((run.metadata ?? {}).stakeholderId as string | undefined) ?? null;

  const judgments = await loadRecentJudgments(deps, run.scope_id, run.workspace_id);
  if (!judgments.length) return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '近 30 天没有可用于评分的判断记录。' } };
  if (!deps.llm?.isAvailable()) throw new Error('评分模型尚未配置');
  const generated = await deps.llm.invoke({
    system: `根据判断记录按以下五个维度给出 0 到 1 的分数。仅输出 JSON，以维度名为键。维度为 ${RUBRIC_DIMENSIONS.join('、')}。`,
    prompt: JSON.stringify(judgments.slice(0, 40)), responseFormat: 'json', maxTokens: 300, taskTag: 'g2-rubric',
  });
  await recordLlmCost(deps, run.id, generated);
  const scoreSchema = z.number().min(0).max(1);
  const parsed = JSON.parse(generated.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  const scores = Object.fromEntries(RUBRIC_DIMENSIONS.map(dim => [dim, scoreSchema.parse(parsed[dim])]));
  await deps.db.query(
    `INSERT INTO ceo_rubric_scores (scope_id,stakeholder_id,dimension,score,evidence_run_id,workspace_id)
     SELECT $1::uuid,$2::uuid,s.key,s.value::numeric,$3,$4::uuid FROM jsonb_each_text($5::jsonb) AS s`,
    [run.scope_id, stakeholderId, run.id, run.workspace_id, JSON.stringify(scores)]);
  return { ok: true, result: { mode: 'llm', dimensions: RUBRIC_DIMENSIONS.length, scores } };
}

type Handler = (deps: CeoEngineDeps, run: CeoRunRow) => Promise<{ ok: boolean; result: any; error?: string }>;

const HANDLERS: Record<string, Handler> = {
  // ─── 新 prompt-based 路径 (N3, 2026-05-03+) — 严格 schema + 质量校验 ──
  // 房间命名入口使用对应 prompt 的结构和质量校验。
  ...(PROMPT_HANDLERS as Record<string, Handler>),

  // ─── 语义化命名 (2026-05-01+) — 保留为 legacy fallback ─────────────
  'warroom-sandbox': handleG3Sandbox,
  // 'boardroom-annotations' 复数版保留，给老 enqueue 调用方
  'boardroom-annotations': (deps, run) => handleLegacyPrompt(deps, run, 'boardroom-annotation'),
  'panorama-aggregate': handleG5,
  // 罗盘 · 言行对账（房间标志 AI 功能 P5-1）：workspace 级
  'compass-say-do': (deps, run) => run.workspace_id
    ? runSayDoAudit(withCostRecording(deps, run.id), { workspaceId: run.workspace_id, ...roomFeatureOpts(run) })
    : Promise.resolve({ ok: false, result: null, error: '[say-do] 缺 workspace_id' }),
  // 态势 · 盲区雷达（房间标志 AI 功能 P5-2）：workspace 级
  'situation-blindspot': (deps, run) => run.workspace_id
    ? runBlindspotRadar(withCostRecording(deps, run.id), { workspaceId: run.workspace_id, ...roomFeatureOpts(run) })
    : Promise.resolve({ ok: false, result: null, error: '[blindspot] 缺 workspace_id' }),
  // 塔台 · 拖延的形状（房间标志 AI 功能 P5-3）：workspace 级
  'tower-delay-shape': (deps, run) => run.workspace_id
    ? runDelayShape(withCostRecording(deps, run.id), { workspaceId: run.workspace_id, ...roomFeatureOpts(run) })
    : Promise.resolve({ ok: false, result: null, error: '[delay-shape] 缺 workspace_id' }),
  // 作战室 · 事前验尸（房间标志 AI 功能 P5-4）：workspace 级
  'war-room-premortem': (deps, run) => run.workspace_id
    ? runPremortem(withCostRecording(deps, run.id), { workspaceId: run.workspace_id, ...roomFeatureOpts(run) })
    : Promise.resolve({ ok: false, result: null, error: '[premortem] 缺 workspace_id' }),
  // 董事会 · 口径一致性审查（房间标志 AI 功能 P5-5）：workspace 级
  'boardroom-consistency': (deps, run) => run.workspace_id
    ? runConsistencyCheck(withCostRecording(deps, run.id), { workspaceId: run.workspace_id, ...roomFeatureOpts(run) })
    : Promise.resolve({ ok: false, result: null, error: '[boardroom-consistency] 缺 workspace_id' }),
  // 阳台 · 三个问题（房间标志 AI 功能 P5-6）：workspace 级
  'balcony-three-questions': (deps, run) => run.workspace_id
    ? runThreeQuestions(withCostRecording(deps, run.id), { workspaceId: run.workspace_id, ...roomFeatureOpts(run) })
    : Promise.resolve({ ok: false, result: null, error: '[balcony-three-questions] 缺 workspace_id' }),

  // ─── Legacy 数字命名 (向后兼容, 通过 metadata.kind 内部分流) ─
  g1: handleG1,
  g2: handleG2,
  g3: handleG3,
  g4: handleG4,
  g5: handleG5,
};

/** 通用入口：runEngine 路由到这里时调用
 *
 * 路由策略:
 *   1. 语义化 axis 直接命中 HANDLERS 表
 *   2. legacy g1..g5 也命中 (handleG3/G4 内部按 metadata.kind 分流)
 *   3. 兜底: axis 以 room 名开头 (e.g. "boardroom-foo") 但未注册 → 返回 error
 */
export async function handleCeoRun(
  deps: CeoEngineDeps,
  run: CeoRunRow,
): Promise<{ ok: boolean; result: any; error?: string }> {
  const handler = HANDLERS[run.axis];
  if (!handler) {
    return { ok: false, result: null, error: `[CEO] unknown axis: ${run.axis}` };
  }
  const startedAt = new Date();
  const force = run.metadata?.force === true;

  // ADR-006 P1.5：L4 生成前比对 memberHash，输入无变化直接跳过 LLM（0 次调用）
  let fingerprint: L4Fingerprint | null = null;
  if (PROMPTS[run.axis] && !['balcony-prompt','boardroom-annotation'].includes(run.axis)) {
    try {
      const ctx = await loadPromptCtx(deps.db, {
        scopeId: run.scope_id ?? null,
        runId: run.id,
        workspaceId: run.workspace_id ?? null,
      });
      fingerprint = extractAxisFingerprint(ctx, run.axis);
      if (!force && fingerprint.dependsOnIds.length > 0) {
        const prevHash = await getStoredL4MemberHash(deps.db, {
          workspaceId: run.workspace_id ?? null,
          scopeId: run.scope_id ?? null,
          axis: run.axis,
        });
        if (prevHash && prevHash === fingerprint.memberHash) {
          return {
            ok: true,
            result: {
              skipped: true,
              reason: 'member_hash_unchanged',
              memberHash: fingerprint.memberHash,
              dependsOnIds: fingerprint.dependsOnIds,
            },
          };
        }
      }
    } catch {
      fingerprint = null;
    }
  }

  let res: { ok: boolean; result: any; error?: string };
  try {
    res = await handler(deps, run);
  } catch (e) {
    return { ok: false, result: null, error: (e as Error).message };
  }
  // G4.3 + P1.5：L4 生成项成功 → 保存最新 memberHash / dependsOnIds 并清掉开跑前标的 dirty
  if (res.ok && roomOfAxis(run.axis)) {
    if (fingerprint && fingerprint.dependsOnIds.length > 0) {
      await saveL4Fingerprint(deps.db, {
        workspaceId: run.workspace_id ?? null,
        scopeId: run.scope_id ?? null,
        axis: run.axis,
        runId: run.id,
        memberHash: fingerprint.memberHash,
        dependsOnIds: fingerprint.dependsOnIds,
      });
    }
    try {
      await clearCeoL4Dirty(deps.db, {
        workspaceId: run.workspace_id ?? null,
        scopeId: run.scope_id ?? null,
        axis: run.axis,
        runId: run.id,
        startedAt,
      });
    } catch (e) {
      console.warn('[ceo/l4] 清除 dirty 失败:', (e as Error).message);
    }
  }
  return res;
}

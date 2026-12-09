import { businessMeeting } from '../rooms/meetingEvidence.js';
// CEO 棱镜 prompt handlers — 用 prompts/ 模块跑 LLM 并写表
//
// 与 runHandlers.ts 老 stub-fallback 路径并存：
//   - 老 axis (g1..g5, compass-echo legacy 等) 走 runHandlers.ts 现有 inline prompt
//   - 新 axis (compass-stars, boardroom-rebuttal, ...) 走这里 — 严格 schema + 质量校验
//
// 设计要点：
//   1. 没 LLM → 直接返回 ok:false (不写 stub 数据，避免污染前端展示层)
//      —— 老 handler 的 "stub 兜底" 是为了让 UI 不崩；这里 axis 全是新增，前端有
//         空状态判断，可以坦然让 LLM 缺位时跳过。
//   2. 输出 zod 严格校验 + 质量校验任一不过 → throw → handler 返回 ok:false
//      → mn_runs.state = 'failed'，error_message 含原因。

import { writeFileSync } from 'node:fs';
import type { CeoEngineDeps, CeoLLMInvokeResult } from '../types.js';
import { PROMPTS, loadPromptCtx, type PromptCtx, type PromptDef } from '../prompts/index.js';
import { renderL3Context, resolveDecisionRef, matchDecisionByText } from '../prompts/l3Context.js';
import { getCeoIdentity } from '../shared/identity.js';

export interface PromptRunRow {
  id: string;
  axis: string;
  scope_kind: string;
  scope_id: string | null;
  /** mn_runs.workspace_id — 显式带到所有 INSERT, 不依赖 042 trigger 兜底
   *  (defense-in-depth: scope_id=null 或父行链断时, trigger 不触发会撞 043 NOT NULL) */
  workspace_id: string | null;
  metadata: Record<string, unknown> | null;
}

interface HandlerResult {
  ok: boolean;
  result?: any;
  error?: string;
}

/** 给所有 prompt 的 system 末尾追加的 JSON 输出硬规则
 *
 * 历史教训：claude-cli 输出的 JSON 字符串值里经常出现未转义的 ASCII " 或裸 `\n`，
 * 比如 `"highlight":"美租 IRR 模型"风险敞口"虚高"` 直接打断 JSON.parse。
 * 用中文 「」 / "" / 全角引号能完全避开此类问题。
 */
const JSON_ESCAPE_RULE = `
[输出硬规则]
- 仅输出一个 JSON 对象，不要前后任何说明文字、不要 markdown 代码围栏。
- JSON 字符串值内部禁止出现裸 ASCII 双引号 (")。需要引用时用中文「」或""""。
- **字符串值内绝对不允许真实换行符**（按 Enter 键产生的）。多段文字必须写在同一行，
  或用字面 \\n（两字符: 反斜杠 + n）转义。如出现裸换行，整条 JSON 解析会失败。
- 仅引用我提供列表中的 ID/名字，不可编造任何 UUID/人名/会议名。
- 仅输出 JSON, 输出完毕直接结束（不要 "以下是 JSON：" 前导文字）。
`;

type InvokeOutcome<T> = { ok: true; out: T; result: CeoLLMInvokeResult } | { ok: false; error: string };

/**
 * 通用 LLM 调用 + 校验流水线。
 * 输出非 JSON / 格式校验 / 质量校验不过时，带上失败原因让模型再改一次（CEO_PROMPT_RETRIES，默认 1，0 关闭）：
 * 2026-12-08 实跑 drift-alert / decisions-capture 都是模型已经生成完才被质量校验拒掉，一次失败就整轮作废。
 * 模型调用本身报错（超时 / 密钥）不重试。每次调用的 token 都累加进 mn_runs.cost_tokens / metadata.llmCalls。
 */
export async function invokeAndValidate<T>(
  deps: CeoEngineDeps,
  def: PromptDef<T>,
  ctx: PromptCtx,
  runId: string,
): Promise<InvokeOutcome<T>> {
  const parsedRetries = Number((process.env.CEO_PROMPT_RETRIES ?? '1').trim());
  const retries = Number.isFinite(parsedRetries) ? Math.max(0, Math.min(2, Math.floor(parsedRetries))) : 1;
  let feedback = '';
  let last: InvokeOutcome<T> & { retryable?: boolean } = { ok: false, error: '[LLM] 未调用' };
  for (let attempt = 0; attempt <= retries; attempt++) {
    last = await invokeOnce(deps, def, ctx, runId, feedback);
    if (last.ok || !last.retryable) break;
    feedback = `\n\n【上一次输出未通过校验，请针对下面的问题修正后重新输出完整 JSON】\n- ${last.error.slice(0, 600)}`;
  }
  if (last.ok) return last;
  return { ok: false, error: last.error };
}

async function invokeOnce<T>(
  deps: CeoEngineDeps,
  def: PromptDef<T>,
  ctx: PromptCtx,
  runId: string,
  feedback: string,
): Promise<{ ok: true; out: T; result: CeoLLMInvokeResult } | { ok: false; error: string; retryable: boolean }> {
  if (!deps.llm?.isAvailable()) {
    return { ok: false, retryable: false, error: '[LLM] 未配置 (设置 CLAUDE_API_KEY/KIMI_API_KEY/OPENAI_API_KEY 任一)' };
  }
  let result: CeoLLMInvokeResult;
  try {
    result = await deps.llm.invoke({
      system: def.systemPrompt(ctx) + JSON_ESCAPE_RULE,
      // G4.3：L4 生成项的输入以 L3 视图为准，按 axis 附上所需片段
      prompt: def.userPrompt(ctx) + renderL3Context(ctx, def.axis) + feedback,
      responseFormat: 'json',
      maxTokens: def.maxTokens ?? 1500,
      temperature: def.temperature ?? 0.6,
      taskTag: def.axis,
    });
  } catch (e) {
    return { ok: false, retryable: false, error: `[LLM invoke] ${(e as Error).message}` };
  }
  // 记 cost
  await recordLlmCost(deps, runId, result);

  let parsed: unknown;
  const stripped = stripCodeFence(result.text);
  // **总是**先用 autoFix 规范化，再 parse —— 避免"先 try 后 fallback"路径下偶发出现
  // e1==e2 同位置不变的诡异情况（实测某些 claude-cli 输出在 catch 分支里不复现 autoFix 效果）。
  // autoFix 对已合法 JSON 是 idempotent —— inStr 状态机只在内嵌裸 ASCII " 后跟非结构符时改写。
  const normalized = autoFixUnescapedQuotes(stripped);
  try {
    parsed = JSON.parse(normalized);
  } catch (e) {
    // 诊断：CEO_DUMP_FAIL=1 时把完整 LLM 输出落盘，便于事后逐字符诊断 autoFix 漏的 case
    if (process.env.CEO_DUMP_FAIL === '1' || process.env.CEO_DUMP_FAIL === 'true') {
      try {
        const path = `/tmp/ceo-llm-fail-${def.axis}-${runId.slice(0, 8)}.txt`;
        writeFileSync(path, result.text, 'utf8');
        console.warn(`[ceo-dump] LLM 输出已落盘: ${path}`);
      } catch { /* ignore */ }
    }
    return {
      ok: false,
      retryable: true,
      error: `[LLM 输出非 JSON] ${(e as Error).message}; head=${stripped.slice(0, 200)}`,
    };
  }
  let out: T;
  try {
    out = def.outputSchema.parse(parsed);
  } catch (e) {
    return { ok: false, retryable: true, error: `[zod 校验] ${(e as Error).message}` };
  }
  for (const check of def.qualityChecks) {
    const err = check(out, ctx);
    if (err) return { ok: false, retryable: true, error: `[quality] ${err}` };
  }
  return { ok: true, out, result };
}

/**
 * 兜底修复：把 JSON 字符串值内部裸 ASCII " 改成 "（U+201C）。
 * 简单状态机扫描：跟踪当前是否在字符串里，遇到 " 时若它后面紧跟 , } ] : " 才算结尾，
 * 否则视为字符串内的引号字符并替换为 "。仅修复一次，失败直接抛回原 JSON 错。
 */
function autoFixUnescapedQuotes(s: string): string {
  const out: string[] = [];
  let inStr = false;
  let escape = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (!inStr) {
      out.push(ch);
      if (ch === '"') inStr = true;
      continue;
    }
    if (escape) { out.push(ch); escape = false; continue; }
    if (ch === '\\') { out.push(ch); escape = true; continue; }
    if (ch === '"') {
      // 看下个非空白字符是否为 JSON 结构符
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      const next = s[j] ?? '';
      if (next === ',' || next === '}' || next === ']' || next === ':' || next === '') {
        out.push(ch);
        inStr = false;
      } else {
        // 视为字符串内裸引号 → 改成中文引号
        out.push('"');
      }
      continue;
    }
    // 字符串内裸控制字符（换行/回车/制表）→ 转义成 \n / \r / \t
    if (ch === '\n') { out.push('\\', 'n'); continue; }
    if (ch === '\r') { out.push('\\', 'r'); continue; }
    if (ch === '\t') { out.push('\\', 't'); continue; }
    out.push(ch);
  }
  return out.join('');
}

/** 去掉 LLM 偶尔输出的 ```json ... ``` 代码围栏（含前后空白与换行）+ 容错抓最长 JSON 子串 */
function stripCodeFence(s: string): string {
  let t = s.trim();
  // claude -p 经常输出: 前导文字 + ```json\n{...}\n``` + 后续文字
  // 优先匹配围栏内内容
  const fenced = t.match(/```(?:json)?\s*([\s\S]+?)```/i);
  if (fenced && fenced[1]) {
    t = fenced[1].trim();
  } else {
    t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  }
  // 仍以非 { 开头时，截到第一个 { 之后最长的平衡 JSON
  if (!t.startsWith('{') && !t.startsWith('[')) {
    const i = t.indexOf('{');
    if (i >= 0) t = t.slice(i);
  }
  return t.trim();
}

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

// ────────────────────────────────────────────────────────────────
// 各 axis 的 handler — 调 invokeAndValidate + 写自己的表
// ────────────────────────────────────────────────────────────────

/** compass-stars → ceo_strategic_lines */
export async function handleCompassStars(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['compass-stars'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const inserted: string[] = [];
  for (const star of r.out.stars) {
    const ins = await deps.db.query(
      `INSERT INTO ceo_strategic_lines (scope_id, name, kind, alignment_score, description, workspace_id)
       VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid)
       RETURNING id::text`,
      [run.scope_id, star.name, star.kind, star.alignment_score, star.description, run.workspace_id],
    );
    inserted.push(String(ins.rows[0]?.id));
  }
  return { ok: true, result: { mode: 'llm', count: inserted.length, ids: inserted } };
}

/** compass-drift-alert → ceo_strategic_echos (fate=refute) */
export async function handleCompassDriftAlert(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['compass-drift-alert'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  if (ctx.strategicLines.length === 0) {
    return { ok: false, error: '无战略线 — 先跑 compass-stars' };
  }
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const validLineIds = new Set(ctx.strategicLines.map((l) => l.id));
  const inserted: string[] = [];
  const skipped: string[] = [];
  for (const a of r.out.alerts) {
    if (!validLineIds.has(a.line_id)) {
      skipped.push(`${a.line_name}(line_id 不存在: ${a.line_id})`);
      continue;
    }
    const sourceMeetingUuid = isUuid(a.source_meeting_id) ? a.source_meeting_id : null;
    const ins = await deps.db.query(
      `INSERT INTO ceo_strategic_echos (line_id, hypothesis_text, fact_text, fate, source_meeting_id, evidence_run_ids, workspace_id)
       VALUES ($1::uuid, $2, $3, 'refute', $4::uuid, ARRAY[$5]::text[], $6::uuid)
       RETURNING id::text`,
      [a.line_id, a.hypothesis_text, a.fact_text, sourceMeetingUuid, run.id, run.workspace_id],
    );
    inserted.push(String(ins.rows[0]?.id));
  }
  if (inserted.length === 0 && skipped.length > 0) {
    return { ok: false, error: `所有 alerts 的 line_id 都无效: ${skipped.join('; ')}` };
  }
  return { ok: true, result: { mode: 'llm', count: inserted.length, skipped: skipped.length } };
}

/** compass-echo → ceo_strategic_echos (batch) */
export async function handleCompassEcho(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['compass-echo'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  if (!ctx.strategicLines.length || (!ctx.meetings.length && !ctx.counterfactuals.some(c => c.meetingId))) {
    return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '决策回声需要战略线和可以引用的会议记录。' } };
  }
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const inserted: string[] = [];
  for (const e of r.out.echos) {
    const sourceMeetingUuid = isUuid(e.source_meeting_id) ? e.source_meeting_id : null;
    const ins = await deps.db.query(
      `INSERT INTO ceo_strategic_echos (line_id, hypothesis_text, fact_text, fate, source_meeting_id, evidence_run_ids, workspace_id)
       VALUES ($1::uuid, $2, $3, $4, $5::uuid, ARRAY[$6]::text[], $7::uuid)
       RETURNING id::text`,
      [e.line_id, e.hypothesis_text, e.fact_text, e.fate, sourceMeetingUuid, run.id, run.workspace_id],
    );
    inserted.push(String(ins.rows[0]?.id));
  }
  return { ok: true, result: { mode: 'llm', count: inserted.length, ids: inserted } };
}

/** boardroom-rebuttal → ceo_rebuttal_rehearsals (batch 2-5 条) */
export async function handleBoardroomRebuttal(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['boardroom-rebuttal'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  if (ctx.directors.length === 0) {
    return { ok: false, error: '无 ceo_directors — 先 seed' };
  }
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const briefId = ctx.brief?.id ?? null;
  const inserted: string[] = [];
  for (const reb of r.out.rebuttals) {
    const role = reb.attacker_role ?? '董事';
    const attackerLabel = `${reb.attacker_name}(${role})`;
    const score = reb.strength_score ?? 0.6;
    const ins = await deps.db.query(
      `INSERT INTO ceo_rebuttal_rehearsals
         (brief_id, scope_id, attacker, attack_text, defense_text, strength_score, generated_run_id, workspace_id)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8::uuid)
       RETURNING id::text`,
      [briefId, run.scope_id, attackerLabel, reb.attack_text, reb.defense_text, score, run.id, run.workspace_id],
    );
    inserted.push(String(ins.rows[0]?.id));
  }
  return { ok: true, result: { mode: 'llm', count: inserted.length, ids: inserted } };
}

/** boardroom-annotation → ceo_boardroom_annotations (单条 per expert) */
export async function handleBoardroomAnnotation(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['boardroom-annotation'];
  const meta = run.metadata ?? {};
  const expertId = meta.expertId as string | undefined;
  const expertName = meta.expertName as string | undefined;
  if (!expertId || !expertName) {
    return { ok: false, error: 'metadata.expertId / expertName 必填' };
  }
  const { rows: profiles } = await deps.db.query(
    `SELECT name, persona, method, signature_phrases AS "signaturePhrases" FROM expert_profiles
      WHERE expert_id=$1 AND is_active AND (workspace_id=$2 OR workspace_id IS NULL OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`,
    [expertId, run.workspace_id]);
  const profile = profiles[0];
  if (!profile) return { ok: false, error: '工作区专家不可用，请重新选择' };
  const ctx = await loadPromptCtx(deps.db, {
    scopeId: run.scope_id,
    runId: run.id,
    workspaceId: run.workspace_id,
    extra: { expertId, expertName: profile.name, expertProfile: profile, contextHint: meta.contextHint },
  });
  if (!ctx.meetings.length) return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '请先添加可引用的会议记录。' } };
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const briefId = ctx.brief?.id ?? null;
  const ins = await deps.db.query(
    `INSERT INTO ceo_boardroom_annotations
       (brief_id, scope_id, expert_id, expert_name, mode, highlight, body_md, citations, generated_run_id, workspace_id)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::uuid)
     RETURNING id::text`,
    [briefId, run.scope_id, expertId, profile.name, r.out.mode, r.out.highlight, r.out.body_md, JSON.stringify(r.out.citations), run.id, run.workspace_id],
  );
  return { ok: true, result: { mode: 'llm', annotationId: String(ins.rows[0]?.id) } };
}

/** boardroom-concerns → ceo_director_concerns */
export async function handleBoardroomConcerns(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['boardroom-concerns'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  if (ctx.directors.length === 0) {
    return { ok: false, error: '无 ceo_directors — 先 seed' };
  }
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const inserted: string[] = [];
  for (const c of r.out.concerns) {
    const sourceMeetingUuid = isUuid(c.source_meeting_id) ? c.source_meeting_id : null;
    const ins = await deps.db.query(
      `INSERT INTO ceo_director_concerns
         (director_id, topic, status, raised_count, source_meeting_id, workspace_id)
       VALUES ($1::uuid, $2, 'pending', $3, $4::uuid, $5::uuid)
       RETURNING id::text`,
      [c.director_id, c.topic, c.raised_count, sourceMeetingUuid, run.workspace_id],
    );
    inserted.push(String(ins.rows[0]?.id));
  }
  return { ok: true, result: { mode: 'llm', count: inserted.length } };
}

/** situation-signal → ceo_external_signals */
export async function handleSituationSignal(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['situation-signal'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  if (ctx.stakeholders.length === 0) {
    return { ok: false, error: '无 ceo_stakeholders — 先 seed' };
  }
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const inserted: string[] = [];
  for (const s of r.out.signals) {
    const ins = await deps.db.query(
      `INSERT INTO ceo_external_signals
         (stakeholder_id, signal_text, source_url, sentiment, ref_asset_id, workspace_id)
       VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid)
       RETURNING id::text`,
      [s.stakeholder_id, s.signal_text, s.source_url, s.sentiment, s.ref_asset_id, run.workspace_id],
    );
    inserted.push(String(ins.rows[0]?.id));
  }
  return { ok: true, result: { mode: 'llm', count: inserted.length } };
}

/** situation-rubric → ceo_rubric_scores (5 条 dim 一次写)
 *
 * fan-out: 当 metadata.stakeholderId 未传时, 自动为本 scope 内每位 stakeholder
 * 都生成一组 5 维评分. LLM 调一次 + 把同一组 scores 复制到 N 个 stakeholder
 * 上 (因为 prompt 输出是 scope-wide 的 5 维 rubric, 各方对它的"主观感受"用
 * stakeholder.kind 微调). UI RubricMatrix 期待 N×5 矩阵, 否则 actor=null.
 */
export async function handleSituationRubric(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['situation-rubric'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };

  const explicitStakeholderId = (run.metadata?.stakeholderId as string | undefined) ?? null;
  let stakeholderIds: (string | null)[];
  if (explicitStakeholderId) {
    stakeholderIds = [explicitStakeholderId];
  } else {
    // fan-out: 取 scope 内所有 stakeholder (不再写 stakeholder_id=null 行 — UI 显示不出来)
    const sks = await deps.db.query(
      `SELECT id::text FROM ceo_stakeholders WHERE scope_id = $1::uuid ORDER BY heat DESC NULLS LAST`,
      [run.scope_id],
    );
    stakeholderIds = (sks.rows ?? []).map((row: any) => String(row.id));
    if (stakeholderIds.length === 0) {
      // 没 stakeholder, 退回到无主路径 (兼容旧行为)
      stakeholderIds = [null];
    }
  }

  let totalRows = 0;
  for (const sid of stakeholderIds) {
    for (const s of r.out.scores) {
      await deps.db.query(
        `INSERT INTO ceo_rubric_scores
           (scope_id, stakeholder_id, dimension, score, evidence_run_id, evidence_text, workspace_id)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::uuid)`,
        [run.scope_id, sid, s.dimension, s.score, run.id, s.evidence_text, run.workspace_id],
      );
      totalRows++;
    }
  }
  return { ok: true, result: { mode: 'llm', dimensions: r.out.scores.length, fanned_to: stakeholderIds.length, rows_inserted: totalRows } };
}

/** balcony-prompt → 更新 ceo_balcony_reflections.prompt */
export async function handleBalconyPrompt(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['balcony-prompt'];
  const meta = run.metadata ?? {};
  const userId = (meta.userId as string | undefined) ?? 'system';
  const weekStart = meta.weekStart as string | undefined;
  const prismId = meta.prismId as string | undefined;
  if (!weekStart || !prismId) {
    return { ok: false, error: 'metadata.weekStart / prismId 必填' };
  }
  const reflectionRes = await deps.db.query(
    `SELECT id::text AS id, question FROM ceo_balcony_reflections
      WHERE user_id = $1 AND week_start = $2 AND prism_id = $3 AND workspace_id=$4::uuid LIMIT 1`,
    [userId, weekStart, prismId, run.workspace_id],
  );
  const reflection = reflectionRes.rows[0];
  if (!reflection) {
    return { ok: false, error: 'reflection 行不存在' };
  }
  const weekly = await deps.db.query(
    `SELECT m.title,m.meeting_date::date::text AS day,
            (SELECT count(*)::int FROM mn_decisions d WHERE d.workspace_id=m.workspace_id AND d.meeting_id::text=m.id AND d.is_current) AS decisions,
            (SELECT count(*)::int FROM v_commitment_ledger c WHERE c.workspace_id=m.workspace_id AND c.meeting_id::text=m.id) AS commitments
       FROM v_mn_meeting m WHERE m.workspace_id=$1 AND m.meeting_date >= $2::date AND m.meeting_date < $2::date + 7
        AND ${businessMeeting('m')} ORDER BY m.meeting_date DESC,m.id LIMIT 12`, [run.workspace_id, weekStart]);
  if (!weekly.rows.length) return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '当周没有会议记录，暂时无法生成事实提示。' } };
  const ctx = await loadPromptCtx(deps.db, {
    scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id,
    extra: { question: reflection.question, prismId, weekStart, weeklyMeetings: weekly.rows },
  });
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const saved = await deps.db.query(
    `UPDATE ceo_balcony_reflections SET prompt = $1, generated_run_id = $2 WHERE id=$3::uuid AND workspace_id=$4::uuid
       AND ($5::boolean OR generated_run_id=$2) RETURNING id`,
    [r.out.prompt_text, run.id, reflection.id, run.workspace_id, !meta.reflectionId],
  );
  if (!saved.rows.length) return { ok: false, error: '反思记录已被更新，请重试' };
  return { ok: true, result: { mode: 'llm', reflectionId: reflection.id } };
}

/** war-room-spark → ceo_war_room_sparks */
export async function handleWarRoomSpark(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['war-room-spark'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const inserted: string[] = [];
  for (const s of r.out.sparks) {
    const ins = await deps.db.query(
      `INSERT INTO ceo_war_room_sparks
         (scope_id, tag, headline, evidence_short, why_evidence, risk_text, seed_group, generated_run_id, workspace_id)
       VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6, $7, $8, $9::uuid)
       RETURNING id::text`,
      [run.scope_id, s.tag, s.headline, s.evidence_short, JSON.stringify(s.why_evidence), s.risk_text, s.seed_group, run.id, run.workspace_id],
    );
    inserted.push(String(ins.rows[0]?.id));
  }
  return { ok: true, result: { mode: 'llm', count: inserted.length } };
}

// ────────────────────────────────────────────────────────────────
// 迭代 2 · 新 5 个 handler — 替代剩余 fixture / seed 来源
// ────────────────────────────────────────────────────────────────

/** compass-narrative → 更新 ceo_briefs.body_md（一页纸战略叙事） */
export async function handleCompassNarrative(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['compass-narrative'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  if (!ctx.brief) return { ok: false, error: '无 draft brief — 先 ensurePrerequisites' };
  if (ctx.strategicLines.length === 0) return { ok: false, error: '无战略线 — 先跑 compass-stars' };
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  // 把 onepager_text + decisions_needed + warning_line 一起拼到 body_md 末尾，兼容前端单字段渲染
  const fullBody = [
    r.out.body_md.trim(),
    '',
    `**一页纸**: ${r.out.onepager_text}`,
    '',
    `**本周该决定的事**:`,
    ...r.out.decisions_needed.map((d: string, i: number) => `${i + 1}. ${d}`),
    '',
    `**⚠ 警示**: ${r.out.warning_line}`,
  ].join('\n');
  await deps.db.query(
    `UPDATE ceo_briefs
        SET body_md = $1,
            generated_run_id = $2,
            generated_at = NOW(),
            updated_at = NOW()
      WHERE id = $3::uuid`,
    [fullBody, run.id, ctx.brief.id],
  );
  return { ok: true, result: { mode: 'llm', briefId: ctx.brief.id, len: fullBody.length } };
}

/** boardroom-brief-toc → 更新 ceo_briefs.toc + page_count */
export async function handleBoardroomBriefToc(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['boardroom-brief-toc'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  if (!ctx.brief) return { ok: false, error: '无 draft brief' };
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  // toc 序列化为 jsonb；附加 forward_pct 与 generated_summary 到 metadata
  await deps.db.query(
    `UPDATE ceo_briefs
        SET toc = $1::jsonb,
            page_count = $2,
            generated_run_id = $3,
            generated_at = NOW(),
            updated_at = NOW()
      WHERE id = $4::uuid`,
    [JSON.stringify(r.out.toc), r.out.page_count, run.id, ctx.brief.id],
  );
  return {
    ok: true,
    result: { mode: 'llm', briefId: ctx.brief.id, chapters: r.out.toc.length, pageCount: r.out.page_count, forwardPct: r.out.forward_pct },
  };
}

/** boardroom-promises → ceo_board_promises (CEO 主动承诺) */
export async function handleBoardroomPromises(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['boardroom-promises'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  if (!ctx.brief) return { ok: false, error: '无 draft brief — board_promises 必须挂 brief' };
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const inserted: string[] = [];
  for (const p of r.out.promises) {
    const ins = await deps.db.query(
      // G4.3 批注层：source_decision_id = LLM 引用的 mn 决策（MDxx 标签映射回 UUID）；
      // 没引用或引用不认识时保留旧的 generated:<run> 占位；来源 run 另记 generated_run_id
      `INSERT INTO ceo_board_promises
         (brief_id, what, owner, due_at, status, source_decision_id, workspace_id, generated_run_id)
       VALUES ($1::uuid, $2, $3, $4::date, $5, $6, $7::uuid, $8::uuid)
       RETURNING id::text`,
      [
        ctx.brief.id, p.what, p.owner, p.due_at, p.status ?? 'in_progress',
        resolveDecisionRef(ctx, p.source_decision_ref) ?? `generated:${run.id}`,
        run.workspace_id, run.id,
      ],
    );
    inserted.push(String(ins.rows[0]?.id));
  }
  return { ok: true, result: { mode: 'llm', count: inserted.length, briefId: ctx.brief.id } };
}

/** war-room-formation → ceo_formation_snapshots */
export async function handleWarRoomFormation(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['war-room-formation'];
  const identity = await getCeoIdentity(deps.db, run.workspace_id).catch(() => null);
  // 拉取本工作区近期真实活跃团队成员（排除外脑名人表与说话人/机主占位词）
  let teamMembers: Array<{ name: string; role: string | null; count: number }> = [];
  if (run.workspace_id) {
    try {
      const tm = await deps.db.query(
        `SELECT c.owner_name AS name, MAX(p.role) AS role, COUNT(*)::int AS cnt
           FROM v_commitment_ledger c
           LEFT JOIN mn_people p ON p.id = c.person_id
          WHERE c.workspace_id = $1::uuid
            AND c.owner_name IS NOT NULL
            AND trim(c.owner_name) <> ''
            AND c.owner_name !~ '^(说话人|Speaker|未知|匿名|待定|挂名|待确认|机主|全团队|双方)'
            AND NOT EXISTS (
              SELECT 1 FROM experts e WHERE lower(trim(e.name)) = lower(trim(c.owner_name))
            )
            AND c.created_at > NOW() - INTERVAL '90 days'
          GROUP BY c.owner_name
          ORDER BY cnt DESC
          LIMIT 10`,
        [run.workspace_id],
      );
      teamMembers = tm.rows.map((r: any) => ({
        name: String(r.name),
        role: r.role ? String(r.role) : null,
        count: Number(r.cnt ?? 0),
      }));
    } catch { /* ignore */ }
  }
  const ctx = await loadPromptCtx(deps.db, {
    scopeId: run.scope_id,
    runId: run.id,
    workspaceId: run.workspace_id,
    extra: { ceoName: identity?.selfPersonName ?? 'CEO', teamMembers },
  });
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  // 本周一开始 (Mon = 1)
  const today = new Date();
  const day = today.getDay() || 7;
  const monday = new Date(today);
  monday.setDate(today.getDate() - (day - 1));
  monday.setHours(0, 0, 0, 0);
  const weekStart = monday.toISOString().slice(0, 10);
  const formationData = {
    nodes: r.out.nodes,
    links: r.out.links,
    conflict_kinds: r.out.conflict_kinds,
    gaps: r.out.gaps,
    generated_run_id: run.id,
  };
  await deps.db.query(
    `INSERT INTO ceo_formation_snapshots (scope_id, week_start, formation_data, conflict_temp, workspace_id)
     VALUES ($1::uuid, $2::date, $3::jsonb, $4, $5::uuid)
     ON CONFLICT (scope_id, week_start) DO UPDATE
       SET formation_data = EXCLUDED.formation_data,
           conflict_temp = EXCLUDED.conflict_temp,
           computed_at = NOW()`,
    [run.scope_id, weekStart, JSON.stringify(formationData), r.out.conflict_temp, run.workspace_id],
  );
  return { ok: true, result: { mode: 'llm', weekStart, nodes: r.out.nodes.length, links: r.out.links.length, gaps: r.out.gaps.length } };
}

/** ceo-decisions-capture → ceo_decisions */
export async function handleCeoDecisionsCapture(deps: CeoEngineDeps, run: PromptRunRow): Promise<HandlerResult> {
  const def = PROMPTS['ceo-decisions-capture'];
  const ctx = await loadPromptCtx(deps.db, { scopeId: run.scope_id, runId: run.id, workspaceId: run.workspace_id });
  const r = await invokeAndValidate(deps, def, ctx, run.id);
  if (!r.ok) return { ok: false, error: r.error };
  const inserted: string[] = [];
  for (const d of r.out.decisions) {
    const ins = await deps.db.query(
      `INSERT INTO ceo_decisions
         (scope_id, title, context, options, chosen_option, rationale, reversibility, confidence, decided_at, workspace_id,
          linked_mn_decision_id)
       VALUES ($1::uuid, $2, $3, $4::jsonb, $5, $6, $7, $8, $9::date, $10::uuid, $11)
       RETURNING id::text`,
      [
        run.scope_id,
        d.title,
        d.context,
        JSON.stringify(d.options),
        d.chosen_option,
        d.rationale,
        d.reversibility,
        d.confidence,
        d.decided_on,
        run.workspace_id,
        // G4.3 批注层：LLM 引用的 mn 决策标签 → UUID；没引用时按标题相近兜底
        resolveDecisionRef(ctx, d.linked_mn_decision_ref) ?? matchDecisionByText(ctx, d.title),
      ],
    );
    inserted.push(String(ins.rows[0]?.id));
  }
  return { ok: true, result: { mode: 'llm', count: inserted.length } };
}

function isUuid(s: string | null | undefined): s is string {
  return typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

/** 入口表 — 给 runHandlers.ts 的 HANDLERS 合并用 */
export const PROMPT_HANDLERS: Record<string, (deps: CeoEngineDeps, run: PromptRunRow) => Promise<HandlerResult>> = {
  'compass-stars':         handleCompassStars,
  'compass-drift-alert':   handleCompassDriftAlert,
  'compass-echo':          handleCompassEcho,
  'compass-narrative':     handleCompassNarrative,
  'boardroom-rebuttal':    handleBoardroomRebuttal,
  'boardroom-annotation':  handleBoardroomAnnotation,
  'boardroom-concerns':    handleBoardroomConcerns,
  'boardroom-brief-toc':   handleBoardroomBriefToc,
  'boardroom-promises':    handleBoardroomPromises,
  'situation-signal':      handleSituationSignal,
  'situation-rubric':      handleSituationRubric,
  'balcony-prompt':        handleBalconyPrompt,
  'war-room-spark':        handleWarRoomSpark,
  'war-room-formation':    handleWarRoomFormation,
  'ceo-decisions-capture': handleCeoDecisionsCapture,
};

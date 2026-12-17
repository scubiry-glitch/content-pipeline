// MeetingNotesEngine — 模块核心编排
// 5 层能力：parse / axes / runs / longitudinal / crosslinks
//
// PR3: parse + axes 层完整；runs / longitudinal / crosslinks 仍为 PR4/5 占位

import type { RunMode } from './types.js';
import { currentTensionReviewsSql, reviewedTensionFields } from './l3/tensionSourceReview.js';
import { attendanceHeaderSql, readAttendanceNote } from './parse/attendanceNote.js';
import { currentDecisionText, isObjectPlaceholder } from './parse/narrativeText.js';
import type {
  MeetingNotesDeps,
  MeetingNotesOptions,
  EnqueueRunRequest,
  RunRecord,
  ScopeRef,
  AxisName,
  AxisVersionRef,
} from './types.js';
import { parseMeeting, type ParseMeetingResult } from './parse/meetingParser.js';
import {
  ALL_AXES,
  AXIS_SUBDIMS,
  runAxisAll,
} from './axes/registry.js';
import type { ComputeResult } from './axes/_shared.js';
import { RunEngine } from './runs/runEngine.js';
import { RunQueue } from './runs/runQueue.js';
import { VersionStore } from './runs/versionStore.js';
import { ScopeService } from './scope/scopeService.js';
import { CrossAxisLinkResolver } from './crosslinks/crossAxisLinkResolver.js';
import { LongitudinalService } from './longitudinal/index.js';
import { registerAnalysisWebhookSubscriber } from './ingest/analysisWebhookSubscriber.js';
import { registerRelationPropagation } from './l3/propagation.js';
import { registerFailedIntake } from './scope/intakeScope.js';
import { registerMeetingGrowth } from './storylineGrowth.js';
import { registerScopeFeedback, registerScopeSuggestOnRunCompleted } from './scope/suggestTriggers.js';

export interface ComputeAxisRequest {
  meetingId?: string;
  scope?: ScopeRef;
  axis: AxisName;
  subDims?: string[];
  replaceExisting?: boolean;
}

export interface ComputeAxisResponse {
  ok: boolean;
  axis: AxisName;
  results: ComputeResult[];
  reason?: string;
}

export class MeetingNotesEngine {
  readonly scopes: ScopeService;
  readonly runEngine: RunEngine;
  readonly versionStore: VersionStore;
  readonly crossLinks: CrossAxisLinkResolver;
  readonly longitudinal: LongitudinalService;

  constructor(
    readonly deps: MeetingNotesDeps,
    readonly options: MeetingNotesOptions = {},
  ) {
    this.scopes = new ScopeService(deps);
    this.versionStore = new VersionStore(deps);
    this.crossLinks = new CrossAxisLinkResolver(deps);
    this.longitudinal = new LongitudinalService(deps);
    this.runEngine = new RunEngine(
      deps,
      (meetingId) => this.getMeetingAxes(meetingId),
      // MN_RUN_CONCURRENCY：worker 执行并发（2026-12-08 laptop-worker 设 5）；
      // options.runConcurrency 显式指定时优先（standalone/测试不受 env 影响）
      { concurrency: options.runConcurrency ?? RunQueue.concurrencyFromEnv() },
    );

    const logPostRun = (e: unknown, msg: string) =>
      console.error(`[MeetingNotes] ${msg}:`, e instanceof Error ? e.message : String(e));

    // Run 完成后触发 crosslink 重算 +（若 scope 不是 meeting）longitudinal 重算
    deps.eventBus.subscribe('mn.run.completed', async (payload: any) => {
      try {
        const run = await this.runEngine.get(payload?.runId);
        if (!run) return;
        await this.crossLinks.recomputeForScope(run.scope.kind, run.scope.id ?? null, run.id);
        if (run.scope.kind !== 'meeting' && run.scope.id) {
          await this.longitudinal.recomputeAll(run.scope.id, run.id);
        } else if (run.scope.kind === 'library') {
          await this.longitudinal.recomputeAll(null, run.id);
        }
      } catch (e) {
        logPostRun(e, 'post-run recompute failed');
      }
    });

    // ADR-006 阶段 2b：会议级运行完成后，给还没挂项目 / 相关方的会议生成分组建议（只建议，不绑定）
    registerMeetingGrowth(deps.eventBus, deps.db, (id) => this.runEngine.get(id), {
      tx: deps.db.withWorkspace,
      logError: logPostRun,
    });
    registerScopeFeedback(deps.eventBus, deps.db.withWorkspace);
    registerFailedIntake(deps.eventBus, deps.db, logPostRun);
    registerScopeSuggestOnRunCompleted(deps.eventBus, deps.db, (runId) => this.runEngine.get(runId), {
      logError: logPostRun,
    });

    // Stage 2 webhook：upload-task 触发的 run 完成/失败时，回调外部 callbackUrl
    registerAnalysisWebhookSubscriber(deps, (runId) => this.runEngine.get(runId));

    // ADR-005 G3.2：relation.changed → L3 传播（派生字段 / needs_review / 风险热度 / scope dirty）
    registerRelationPropagation(deps);
  }

  // ============================================================
  // Health
  // ============================================================

  async health(): Promise<{ ok: true; version: string }> {
    return { ok: true, version: '0.3.0-axes' };
  }

  // ============================================================
  // Layer 1 — parse
  // ============================================================

  async parseMeeting(assetId: string): Promise<ParseMeetingResult> {
    return parseMeeting(this.deps, assetId);
  }

  // ============================================================
  // Layer 2 — axes
  // ============================================================

  async computeAxis(req: ComputeAxisRequest): Promise<ComputeAxisResponse> {
    if (req.axis === 'all') {
      const allResults: ComputeResult[] = [];
      for (const ax of ALL_AXES) {
        const r = await runAxisAll(this.deps, ax, {
          meetingId: req.meetingId,
          scopeId: req.scope?.id ?? null,
          scopeKind: req.scope?.kind,
          replaceExisting: req.replaceExisting,
        });
        allResults.push(...r);
      }
      return { ok: true, axis: 'all', results: allResults };
    }

    const axisKey = req.axis;
    if (!AXIS_SUBDIMS[axisKey]) {
      return { ok: false, axis: req.axis, results: [], reason: `unknown-axis:${req.axis}` };
    }

    const results = await runAxisAll(this.deps, axisKey, {
      meetingId: req.meetingId,
      scopeId: req.scope?.id ?? null,
      scopeKind: req.scope?.kind,
      replaceExisting: req.replaceExisting,
    }, req.subDims);

    return { ok: true, axis: req.axis, results };
  }

  /** 聚合单个 meeting 的四轴数据给前端
   *  17 条 SQL 全部 Promise.all 并行，从串行 ~150ms 降到 ~30-50ms（取决于最慢的那条）。
   *  mn_tensions 表可能未迁移，单独 try/catch 兜底空数组。 */
  async getMeetingAxes(meetingId: string): Promise<Record<string, any>> {
    const q = (sql: string) => this.deps.db.query(sql, [meetingId]);
    const [
      commitmentsR, roleTrajectoryR, speechQualityR, silenceSignalsR,
      decisionsR, assumptionsR, openQuestionsR, risksR,
      judgmentsR, mentalModelsR, cognitiveBiasesR, counterfactualsR, evidenceGradesR,
      decisionQualityR, meetingNecessityR, affectCurveR,
      tensionsR,
    ] = await Promise.all([
      q(`SELECT id, person_id, text, due_at, state, progress, created_at
           FROM mn_commitments WHERE meeting_id = $1 AND node_status = 'active' ORDER BY due_at NULLS LAST`),
      q(`SELECT person_id, role_label, confidence
           FROM mn_role_trajectory_points WHERE meeting_id = $1`),
      q(`SELECT person_id, entropy_pct, followed_up_count, quality_score, sample_quotes
           FROM mn_speech_quality WHERE meeting_id = $1`),
      q(`SELECT person_id, topic_id, state, anomaly_score
           FROM mn_silence_signals WHERE meeting_id = $1 AND state <> 'spoke'`),
      q(`SELECT id, title, proposer_person_id, confidence, is_current, rationale, based_on_ids, superseded_by_id
           FROM mn_decisions WHERE meeting_id = $1 AND node_status = 'active'
             AND EXISTS (SELECT 1 FROM assets a WHERE a.id = mn_decisions.meeting_id::text AND a.workspace_id = mn_decisions.workspace_id)
           ORDER BY created_at, id`),
      q(`SELECT id, text, evidence_grade, verification_state, confidence, underpins_decision_ids
           FROM mn_assumptions WHERE meeting_id = $1 AND node_status = 'active' ORDER BY evidence_grade`),
      q(`SELECT id, text, category, status, times_raised, owner_person_id
           FROM mn_open_questions
          WHERE (first_raised_meeting_id = $1 OR last_raised_meeting_id = $1) AND node_status = 'active'`),
      q(`SELECT id, text, severity, mention_count, heat_score, trend, action_taken
           FROM mn_risks
          WHERE scope_id IN (SELECT scope_id FROM mn_scope_members WHERE meeting_id = $1)
            AND node_status = 'active'
          ORDER BY heat_score DESC`),
      q(`SELECT id, text, domain, generality_score, reuse_count, author_person_id
           FROM mn_judgments WHERE $1 = ANY(linked_meeting_ids) AND node_status = 'active' ORDER BY generality_score DESC`),
      q(`SELECT id, model_name, invoked_by_person_id, correctly_used, outcome, confidence
           FROM mn_mental_model_invocations WHERE meeting_id = $1`),
      q(`SELECT id, bias_type, where_excerpt, by_person_id, severity, mitigated
           FROM mn_cognitive_biases WHERE meeting_id = $1 ORDER BY severity DESC`),
      q(`SELECT id, rejected_path, rejected_by_person_id, tracking_note,
                next_validity_check_at, current_validity
           FROM mn_counterfactuals WHERE meeting_id = $1 AND node_status = 'active'`),
      q(`SELECT dist_a, dist_b, dist_c, dist_d, weighted_score
           FROM mn_evidence_grades WHERE meeting_id = $1`),
      q(`SELECT overall, clarity, actionable, traceable, falsifiable, aligned, notes
           FROM mn_decision_quality WHERE meeting_id = $1`),
      q(`SELECT verdict, suggested_duration_min, reasons
           FROM mn_meeting_necessity WHERE meeting_id = $1`),
      q(`SELECT samples, tension_peaks, insight_points
           FROM mn_affect_curve WHERE meeting_id = $1`),
      q(`SELECT id, tension_key, between_ids, topic, intensity, summary,
                COALESCE(NULLIF(moments, '[]'::jsonb), NULLIF(meta->'moments', 'null'::jsonb), '[]'::jsonb) AS moments,
                computed_at
           FROM mn_tensions WHERE meeting_id = $1 ORDER BY intensity DESC`)
        .catch(() => ({ rows: [] as any[] })),  // mn_tensions 表未迁移时降级
    ]);

    return {
      meetingId,
      people: {
        commitments: commitmentsR.rows,
        role_trajectory: roleTrajectoryR.rows,
        speech_quality: speechQualityR.rows,
        silence_signals: silenceSignalsR.rows,
      },
      projects: {
        decisions: decisionsR.rows,
        assumptions: assumptionsR.rows,
        open_questions: openQuestionsR.rows,
        risks: risksR.rows,
      },
      knowledge: {
        judgments: judgmentsR.rows,
        mental_models: mentalModelsR.rows,
        cognitive_biases: cognitiveBiasesR.rows,
        counterfactuals: counterfactualsR.rows,
        evidence_grades: evidenceGradesR.rows[0] ?? null,
      },
      meta: {
        decision_quality: decisionQualityR.rows[0] ?? null,
        meeting_necessity: meetingNecessityR.rows[0] ?? null,
        affect_curve: affectCurveR.rows[0] ?? null,
      },
      tension: {
        intra_meeting: tensionsR.rows,
      },
    };
  }

  /**
   * 会议详情三变体 A/B/C 聚合数据。PR3 同源数据 + 不同聚合视角：
   *   A Editorial:  长文结构（章节 + 侧栏）
   *   B Workbench: 三栏（structure / claims / experts & actions）
   *   C Threads:    以 person 为中心的网络
   */
  async getMeetingDetail(
    meetingId: string,
    view: 'A' | 'B' | 'C' = 'A',
    opts: { forceAxes?: boolean; includeAttendanceNote?: boolean } = {},
  ): Promise<Record<string, any>> {
    const [axes, assetRows] = await Promise.all([
      this.getMeetingAxes(meetingId),
      this.deps.db.query(
        `SELECT title,
                metadata->>'occurred_at'   AS occurred_at,
                metadata#>>'{titleEvidence,meetingDate}' AS reviewed_meeting_date,
                COALESCE(NULLIF(metadata#>>'{analysis,date}', ''), NULLIF(metadata->>'meeting_date', '')) AS documented_date,
                metadata->>'participants'   AS participants_raw,
                CASE WHEN $2::boolean THEN ${attendanceHeaderSql} END AS attendance_header,
                metadata->>'meeting_kind'  AS meeting_kind,
                metadata->>'analysis'       AS analysis_raw,
                ${currentTensionReviewsSql}  AS tension_reviews,
                created_at
           FROM assets WHERE id = $1 LIMIT 1`,
        [meetingId, opts.includeAttendanceNote === true],
      ),
    ]);
    const asset = assetRows.rows[0] ?? null;
    const title = asset?.title ?? null;
    const occurredAt = asset?.occurred_at ?? null;
    // Normalize Date object → ISO string; take the date-only portion (YYYY-MM-DD)
    const toDateStr = (v: any): string | null => {
      if (!v) return null;
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      const s = String(v);
      // Try to parse as Date in case it's a locale string
      const d = new Date(s);
      if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
      return s.slice(0, 10);
    };
    const dateFallback = asset?.reviewed_meeting_date === 'unknown' ? asset.documented_date : asset?.created_at;
    const dateStr = toDateStr(occurredAt) ?? toDateStr(dateFallback);
    // Pass through full participant shape (id/initials/tone/speakingPct) so
    // VariantEditorial 的 P() 能用 API 提供的 ID 解析人名/头像，而不是回落到 mock。
    let participants: Array<{
      id?: string;
      name: string;
      rawLabel?: string;
      role?: string;
      initials?: string;
      tone?: string;
      speakingPct?: number;
    }> = [];
    try {
      const raw = asset?.participants_raw;
      if (raw) {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (Array.isArray(parsed)) {
          participants = parsed.map((p: any) => {
            if (typeof p === 'string') return { name: p };
            return {
              id: typeof p?.id === 'string' ? p.id : undefined,
              name: String(p?.name ?? ''),
              ...(typeof p?.rawLabel === 'string' && p.rawLabel ? { rawLabel: p.rawLabel } : {}),
              role: p?.role,
              initials: typeof p?.initials === 'string' ? p.initials : undefined,
              tone: typeof p?.tone === 'string' ? p.tone : undefined,
              speakingPct: typeof p?.speakingPct === 'number' ? p.speakingPct : undefined,
            };
          });
        }
      }
    } catch { /* ignore parse errors */ }

    // metadata.analysis fast-path: 当 assets.metadata.analysis 是结构化对象时，
    // 直接按前端 _apiAdapters 期望的 sections 形状返回；解决了原本把多张轴表数组
    // 硬塞进 minutes/tension/... body 的 schema mismatch（adapter 期望对象/特定字段）。
    let storedAnalysis: any = null;
    try {
      const raw = asset?.analysis_raw;
      if (raw) {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed && typeof parsed === 'object') storedAnalysis = parsed;
      }
    } catch { /* ignore parse errors */ }

    // participants 无 id 时按 canonical_name 解析 mn_people 补齐：roster lane 需要 person id
    // 才能被 makeLaneResolver 解析（ids.has(ref)），否则信念事件/人物轨道全部不可见
    const missingIds = participants.filter(p => !p.id && p.name);
    if (missingIds.length) {
      try {
        const resolved = await this.deps.db.query(
          `SELECT p.id::text AS id, p.canonical_name AS name
             FROM mn_people p
             JOIN assets a ON a.workspace_id = p.workspace_id
            WHERE a.id::text = $1 AND p.canonical_name = ANY($2::text[])`,
          [meetingId, [...new Set(missingIds.map(p => p.name))]],
        );
        const idByName = new Map<string, string>();
        for (const row of resolved.rows as Array<{ id: string; name: string }>) {
          if (row.id && row.name && !idByName.has(row.name)) idByName.set(row.name, row.id);
        }
        for (const p of participants) if (!p.id) p.id = idByName.get(p.name);
      } catch { /* 名册解析失败时保持无 id（诚实降级） */ }
    }

    const attendanceNote = opts.includeAttendanceNote && !participants.length ? readAttendanceNote(asset?.attendance_header) : undefined;
    const attendance = attendanceNote ? { participants, attendanceNote } : { participants };
    if (view === 'A') {
      // forceAxes：调试 / 对比新生成质量时绕过 metadata.analysis fast-path
      if (storedAnalysis && !opts.forceAxes) {
        let minutes = storedAnalysis.summary ?? {};
        if (isObjectPlaceholder(minutes.decision)) {
          minutes = { ...minutes, decision: currentDecisionText(axes.projects.decisions) };
        }
        return {
          view: 'A',
          meetingId,
          title,
          date: dateStr,
          ...attendance,
          sections: [
            { id: 'minutes',       title: '纪要',      body: minutes },
            { id: 'tension',       title: '张力点',    body: Array.isArray(storedAnalysis.tension)
              ? storedAnalysis.tension.map((card: any, i: number) => {
                  const saved = asset?.tension_reviews?.['detail/' + i];
                  const fields = saved && card && reviewedTensionFields(card, storedAnalysis._generated?.runId, saved);
                  return fields ? { ...card, ...fields } : card;
                }) : [] },
            // staged 重跑后 metadata.analysis 里的 v1 newCognition 常为空数组；
            // 此时回退 axes knowledge 数据（judgments+counterfactuals），避免旧 analysis 快路径把已入库的知识轴数据挡在页面外
            { id: 'new-cognition', title: '新认知',    body: (Array.isArray(storedAnalysis.newCognition) && storedAnalysis.newCognition.length > 0)
              ? storedAnalysis.newCognition
              : [...(axes.knowledge.judgments ?? []), ...(axes.knowledge.counterfactuals ?? [])] },
            { id: 'focus-map',     title: '焦点地图',  body: storedAnalysis.focusMap      ?? [] },
            { id: 'consensus',     title: '共识/分歧', body: storedAnalysis.consensus     ?? [] },
            { id: 'cross-view',    title: '跨视角',    body: storedAnalysis.crossView     ?? [] },
          ],
        };
      }
      // axes-driven：用真实计算的 axes 数据组装成 view A schema
      // 与 storedAnalysis 字段一致，让前端 _apiAdapters 能直接渲染
      const minutesBody = {
        decision: '',
        actionItems: axes.people.commitments ?? [],
        risks: (axes.projects.risks ?? []).map((r: any) => r?.text ?? '').filter(Boolean),
        decisions: axes.projects.decisions ?? [],
      };
      return {
        view: 'A',
        meetingId,
        title,
        date: dateStr,
        ...attendance,
        sections: [
          { id: 'minutes',       title: '纪要',      body: minutesBody },
          // 张力点用 tension axis 的 intra_meeting（之前错配到 cognitive_biases）
          { id: 'tension',       title: '张力点',    body: axes.tension?.intra_meeting ?? [] },
          // 新认知 = judgments + counterfactuals（认知翻转的两类原料）
          { id: 'new-cognition', title: '新认知',    body: [
            ...(axes.knowledge.judgments ?? []),
            ...(axes.knowledge.counterfactuals ?? []),
          ] },
          // 焦点地图 = speech_quality（每人的发言质量分布）
          { id: 'focus-map',     title: '焦点地图',  body: axes.people.speech_quality ?? [] },
          // 共识/分歧 = assumptions + open_questions（机器版 C/D 集合）
          { id: 'consensus',     title: '共识/分歧', body: [
            ...(axes.projects.assumptions ?? []),
            ...(axes.projects.open_questions ?? []),
          ] },
          // 跨视角 = cognitive_biases（含 by_person 的 cross-references）
          { id: 'cross-view',    title: '跨视角',    body: axes.knowledge.cognitive_biases ?? [] },
        ],
      };
    }
    if (view === 'B') {
      return {
        view: 'B',
        meetingId,
        title,
        date: dateStr,
        ...attendance,
        left:   { speakers: axes.people.speech_quality, structure: axes.projects.decisions },
        center: { claims: axes.projects.assumptions, tensions: axes.knowledge.cognitive_biases },
        right:  { commitments: axes.people.commitments, openQuestions: axes.projects.open_questions },
      };
    }
    // nodes 兜底：mn_role_trajectory_points 表空时（LLM 没抽到角色或表没建好），
    // 从 mn_speech_quality 派生角色——quality_score 高的当 'decider'，followed_up_count
    // 高的当 'moderator'，其余 'contributor'。让 view C 的 trajectory 区段不再空白。
    let nodes: any[] = axes.people.role_trajectory ?? [];
    if (nodes.length === 0 && Array.isArray(axes.people.speech_quality)) {
      const sq = axes.people.speech_quality as Array<any>;
      // 复制一份按 quality_score 排序
      const byScore = [...sq].sort((a, b) => Number(b.quality_score ?? 0) - Number(a.quality_score ?? 0));
      const top = new Set<string>(byScore.slice(0, 1).map((r) => String(r.person_id)));
      const byFollowup = [...sq].sort((a, b) => Number(b.followed_up_count ?? 0) - Number(a.followed_up_count ?? 0));
      const moderator = byFollowup[0] && Number(byFollowup[0].followed_up_count ?? 0) >= 2
        ? String(byFollowup[0].person_id)
        : null;
      nodes = sq
        .filter((r) => r.person_id)
        .map((r) => {
          const pid = String(r.person_id);
          let role: string = 'contributor';
          if (top.has(pid)) role = 'decider';
          else if (pid === moderator) role = 'moderator';
          return {
            person_id: pid,
            role_label: role,
            confidence: 0.5,  // 派生值标 0.5 区别于 LLM 高置信
          };
        });
    }

    return {
      view: 'C',
      meetingId,
      title,
      date: dateStr,
      ...attendance,
      nodes,
      threads: axes.people.commitments,
      influence: axes.people.speech_quality,
    };
  }

  // ============================================================
  // Layer 3 — runs / versions（PR4 实现）
  // ============================================================

  async enqueueRun(req: EnqueueRunRequest): Promise<{ ok: boolean; runId?: string; reason?: string }> {
    return this.runEngine.enqueue(req);
  }

  /**
   * 改动三 (DAG)：单场会议入库后一次性铺开 L1 + L2 调度。
   *
   * - L1: 1 条 axis='meta' run（含 decision_quality / meeting_necessity / affect_curve）
   *       + 1 条 axis='tension' run；scope=meeting
   * - L2: people / projects / knowledge 三轴，scope 由调用方决定（通常 = 会议所属 project）
   *       depends_on = [meta.id, tension.id]，由 recoverQueuedRuns 的 DAG gate 卡住等 L1 完成
   *
   * 老调用方继续使用单条 enqueueRun 不参与 DAG（stage=NULL 路径），完全兼容。
   *
   * 注：仅 mode='multi-axis' 才参与 DAG；claude-cli/api-oneshot 走单条一次性 run。
   */
  async enqueueDagForMeeting(args: {
    meetingId: string;
    aggregateScope: { kind: 'project' | 'client' | 'topic' | 'library'; id?: string };
    preset?: 'lite' | 'standard' | 'max';
    triggeredBy?: 'auto' | 'manual' | 'schedule' | 'cascade';
    workspaceId?: string;
    /** 仅 multi-axis 模式入 DAG；其它模式直接退回单条 axis='all' run */
    mode?: RunMode;
  }): Promise<{
    ok: boolean;
    l1Ids?: string[];
    l2Ids?: string[];
    reason?: string;
  }> {
    const mode = args.mode ?? 'multi-axis';
    const preset = args.preset ?? 'standard';
    const triggeredBy = args.triggeredBy ?? 'auto';

    if (mode !== 'multi-axis') {
      // 兼容：非 DAG 模式落回单条 axis='all' 全量 run
      const r = await this.runEngine.enqueue({
        scope: { kind: 'meeting', id: args.meetingId },
        axis: 'all',
        preset,
        triggeredBy,
        mode,
        workspaceId: args.workspaceId,
        triggerMeetingId: args.meetingId,
      });
      return r.ok && r.runId ? { ok: true, l1Ids: [r.runId], l2Ids: [] } : { ok: false, reason: r.reason };
    }

    // L1 阶段：meta + tension（per-meeting）
    const l1Ids: string[] = [];
    for (const axis of ['meta', 'tension'] as const) {
      const r = await this.runEngine.enqueue({
        scope: { kind: 'meeting', id: args.meetingId },
        axis,
        preset,
        triggeredBy,
        mode: 'multi-axis',
        stage: 'L1_meeting',
        triggerMeetingId: args.meetingId,
        workspaceId: args.workspaceId,
      });
      if (r.ok && r.runId) l1Ids.push(r.runId);
    }

    // L2 阶段：people / projects / knowledge（聚合到 args.aggregateScope）
    // depends_on = 全部 L1 ids；DAG gate 会在 recoverQueuedRuns 里阻塞直到所有 L1 succeeded
    const l2Ids: string[] = [];
    for (const axis of ['people', 'projects', 'knowledge'] as const) {
      const r = await this.runEngine.enqueue({
        scope: args.aggregateScope,
        axis,
        preset,
        triggeredBy: 'cascade',
        mode: 'multi-axis',
        stage: 'L2_aggregate',
        dependsOn: l1Ids,
        triggerMeetingId: args.meetingId,
        workspaceId: args.workspaceId,
      });
      if (r.ok && r.runId) l2Ids.push(r.runId);
    }

    return { ok: l1Ids.length > 0, l1Ids, l2Ids };
  }

  async getRun(id: string): Promise<RunRecord | null> {
    return this.runEngine.get(id);
  }

  async listRuns(filter: {
    scopeKind?: string;
    scopeId?: string | null;
    axis?: string;
    module?: string;
    state?: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
    limit?: number;
    workspaceId?: string;
    includeArchived?: boolean;
  }): Promise<RunRecord[]> {
    return this.runEngine.list(filter);
  }

  /** run 软归档（P5）：metadata.archived 标记，列表默认隐藏；不删行 */
  async setRunArchived(id: string, archived: boolean): Promise<boolean> {
    return this.runEngine.setArchived(id, archived);
  }

  async cancelRun(id: string): Promise<boolean> {
    return this.runEngine.cancel(id);
  }

  /** Opt-9 (O9) 续传 failed/cancelled run，从 metadata.checkpoint 续跑 */
  async resumeRun(id: string): Promise<{ ok: boolean; reason?: string }> {
    return this.runEngine.resume(id);
  }

  /** F4 · run 队列 + DB 状态运维诊断 */
  async workerPanel(ws: string, change?: {worker:string; instance:string; paused:boolean}) {
    const {workerPanel} = await import('../../kernel/operations/dispatch.js');
    const db = this.deps.db;
    return db.withWorkspace ? db.withWorkspace(ws, tx=>workerPanel(tx,ws,change)) : workerPanel(db,ws,change);
  }

  async getRunDiagnostics(workspaceId?: string) {
    const diagnostics = await this.runEngine.getDiagnostics();
    if (!workspaceId) return diagnostics;
    const { dispatchStatus } = await import('../../kernel/operations/dispatch.js');
    const db = this.deps.db;
    const dispatch = db.withWorkspace
      ? await db.withWorkspace(workspaceId, tx => dispatchStatus(tx, workspaceId))
      : await dispatchStatus(db, workspaceId);
    return { ...diagnostics, dispatch };
  }

  /** Fix-① · 清理 last_heartbeat_at IS NULL 且 started_at 已早于 staleMin 的"从未起步"孤儿 run */
  async reapOrphans(opts: { staleMin?: number } = {}) {
    return this.runEngine.reapOrphans(opts);
  }

  async listAxisVersions(workspaceId: string, scope: ScopeRef, axis: AxisName): Promise<AxisVersionRef[]> {
    const rows = await this.versionStore.listVersions(workspaceId, scope.kind, scope.id ?? null, axis);
    return rows.map((r) => ({
      id: r.id,
      runId: r.runId,
      scope,
      axis,
      versionLabel: r.versionLabel,
      createdAt: r.createdAt,
    }));
  }

  async diffVersions(workspaceId: string, aId: string, bId: string) {
    return this.versionStore.diff(workspaceId, aId, bId);
  }

  // ============================================================
  // Layer 4 — longitudinal（PR5 实现）
  // ============================================================

  async computeLongitudinal(req: {
    scopeId: string | null;
    kind?: 'belief_drift' | 'decision_tree' | 'model_hit_rate' | 'all';
  }): Promise<{ ok: boolean; result?: any }> {
    if (!req.kind || req.kind === 'all') {
      const out = await this.longitudinal.recomputeAll(req.scopeId);
      return { ok: true, result: out };
    }
    if (!req.scopeId && (req.kind === 'belief_drift' || req.kind === 'decision_tree')) {
      return { ok: false, result: { reason: 'scopeId required for this kind' } };
    }
    if (req.kind === 'belief_drift') {
      return { ok: true, result: await this.longitudinal.beliefDrift.recomputeForScope(req.scopeId!) };
    }
    if (req.kind === 'decision_tree') {
      return { ok: true, result: await this.longitudinal.decisionTree.recomputeForScope(req.scopeId!) };
    }
    return { ok: true, result: await this.longitudinal.modelHitRate.recomputeForScope(req.scopeId) };
  }

  async getLongitudinal(scopeId: string, kind: 'belief_drift' | 'decision_tree' | 'model_hit_rate'): Promise<any> {
    if (kind === 'belief_drift') return this.longitudinal.beliefDrift.list(scopeId);
    if (kind === 'decision_tree') return this.longitudinal.decisionTree.latestForScope(scopeId);
    return this.longitudinal.modelHitRate.listForScope(scopeId);
  }

  // ============================================================
  // Layer 5 — cross-axis links（PR4 实现）
  // ============================================================

  async getCrossAxisLinks(req: {
    scope: ScopeRef;
    axis: AxisName;
    itemId: string;
  }): Promise<Array<{
    targetAxis: AxisName;
    targetItemType: string;
    targetItemId: string;
    relationship: string;
    score: number;
  }>> {
    const links = await this.crossLinks.listBySource(req.axis, req.itemId);
    return links.map((l) => ({
      targetAxis: l.targetAxis as AxisName,
      targetItemType: l.targetItemType,
      targetItemId: l.targetItemId,
      relationship: l.relationship,
      score: l.score,
    }));
  }
}

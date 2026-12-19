import { captureOverflow } from './actionOverflow.js';
import { stagedOwnerFilter } from './runOwner.js';
// runs/staged/stagedRunner.ts — staged 模式编排（ADR-005 §6）
//
// Stage 0  准备上下文 ─── 纯代码（stage0.ts）
// Stage 1  骨架抽取 ───── LLM（stage1.ts）
// Stage 4  校验 ───────── 纯代码 + 按批修复调用（每字段 1 次，stage4.ts）；Phase 1 先放在 1 → 1.5 之间，保证落库节点有有效证据
// Stage 1.5 身份解析 ──── 纯代码 + 落库（stage15.ts）
// Stage 2  跨会议对齐 ─── 代码召回（stage2Recall.ts）+ LLM 判定，只写 L2 边（stage2.ts）；
//                         MN_STAGED_STAGE2=0 关闭；出错只记 metadata，不让 run 失败
// Stage 3  解读层 ─────── 4 路并行 LLM（stage3.ts），与 Stage 2 并行（都只依赖 Stage 1.5）；
//                         MN_STAGED_STAGE3=0 关闭，MN_STAGED_STAGE3_BRANCHES=2 合并为 2 路；出错不让 run 失败
// Stage 5  渲染 ───────── 模板（analysis / metrics / sourceEntry / wiki 主体页）+ 1 次叙述调用（stage5.ts）；
//                         MN_STAGED_STAGE5=0 关闭；ctx.wikiRoot 为空时不写 wiki；出错不让 run 失败
// 事件 ────────────────── 写完边后发 relation.changed（本场 + 被重放的会议）→ L3 传播（l3/propagation.ts）
//
// 每个 stage 的统计合并写入 mn_runs.metadata.staged.<stage>，前端 / 评估脚本据此对比。

import { shadowNote } from '../../memory/shadow.js';
import { exchangeTarget } from '../../../../config/meetingExchange.js';
import { withMeetingSources } from './meetingExchange.js';
import { stageCheckpoint } from './checkpoint.js';
import { createHash } from 'node:crypto';
import { checkMeetingQuality, persistQualityGate, gateSummaryLine, type QualityGateResult } from './qualityGate.js';
import type { MeetingNotesDeps } from '../../types.js';
import type { Stage0Result } from './stage0.js';
import { ENTITY_REGISTRY_TYPES, prepareStagedInput } from './stagedInput.js';
import { WorkspaceLock } from '../workspaceLock.js';
import { replayAfterBackfill, type ReplaySummary } from './stage2Replay.js';
import { captureRelationVersions } from './relationVersion.js';
import { snapshotActions } from './actionVersion.js';
import { snapshotMandates, storeMandates } from './stageMandates.js';
import { runStage1, type Stage1Result } from './stage1.js';
import { resolveIdentities, persistStagedSkeleton, type PersistResult } from './stage15.js';
import { runStage4, type Stage4Result, type QualityReport } from './stage4.js';
import { applySummaryReconcile, findSummarySibling, reconcileSummary } from './summaryReconcile.js';
import { summaryReconcileEnabled } from '../../../../config/stagedFlags.js';
import { recallCandidates } from './stage2Recall.js';
import { runStage2, type Stage2Result } from './stage2.js';
import { captureFactSpans } from './factSpans.js';
import { captureFactWork } from './stageFactWork.js';
import { runStage3, type Stage3Result } from './stage3.js';
import { stage3BranchesFromEnv, stage3WarmupFromEnv, stage3WarmupDelayFromEnv } from './prompts/interpret.js';
import { stagedLlmProviderFromEnv, withProviderOverride } from './stagedLlm.js';
import { assertMeetingWorkspace } from '../../../../kernel/operations/accountSlots.js';
import { splitDecorators } from '../../axes/decoratorStack.js';
import { observeIdentitySource } from '../../review/observeIdentitySource.js';
import { emitRelationChanged, emitMeetingAnalyzed } from '../../l3/propagation.js';
import { createPool } from '../../../../db/connection.js';
import * as stage5Mod from './stage5.js';
import type { Stage5Result } from './stage5.js';

export type StagedStepKey = 'ingest' | 'segment' | 'dispatch' | 'dec' | 'axes' | 'synth' | 'render';

export interface StagedContext {
  /** Historical repair tickets authorize an isolated candidate for this meeting only. */
  onlyCurrentMeeting?: boolean;
  runId: string;
  meetingId: string;
  writeStep: (step: StagedStepKey, ratio: number, label: string) => Promise<void>;
  /** 装饰器栈（'a|b|c'），Stage 3 各路注入 DECORATOR_FRAGMENTS */
  strategySpec?: string | null;
  /** axis → 专家人设（buildExpertPersonaByAxis），Stage 3 按分路注入 */
  personaByAxis?: Record<string, string>;
  /** Stage 5 写 wiki 的根目录（runEngine 按 workspace 解析）；为空时 Stage 5 只写 analysis */
  wikiRoot?: string | null;
}

export interface StagedRunResult {
  stage0: Stage0Result;
  stage1: Stage1Result;
  stage4: Stage4Result;
  persisted: PersistResult;
  /** Stage 2 结果；关闭或出错时为 null */
  stage2: Stage2Result | null;
  /** Stage 3 结果；关闭或出错时为 null */
  stage3: Stage3Result | null;
  /** Stage 5 结果；关闭或出错时为 null */
  stage5: Stage5Result | null;
  qualityGate: QualityGateResult;
}

export { ENTITY_REGISTRY_TYPES };
/** Stage 2 的 workspace 串行锁（进程内单例） */
export const stage2WorkspaceLock = new WorkspaceLock({
  lockPrefix: 'mn:',
  pool: () =>
    process.env.VITEST === 'true' || process.env.MN_ADVISORY_LOCK === '0'
      ? null
      : createPool(),
});

export async function mergeStagedMetadata(
  deps: MeetingNotesDeps,
  runId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const owner = stagedOwnerFilter(3);
  try {
    await deps.db.query(
      `UPDATE mn_runs
          SET metadata = jsonb_set(
                COALESCE(metadata, '{}'::jsonb),
                '{staged}',
                COALESCE(metadata->'staged', '{}'::jsonb) || $2::jsonb
              )
        WHERE id = $1 ${owner.sql}`,
      [runId, JSON.stringify(patch), ...owner.args],
    );
  } catch (e) {
    console.warn('[stagedRunner] metadata.staged 写入失败:', (e as Error).message);
  }
}

/** 质量报告写到 mn_runs.metadata.qualityReport（顶层，评估脚本 / 前端直接读） */
export async function writeQualityReport(deps: MeetingNotesDeps, runId: string, report: QualityReport): Promise<void> {
  const owner = stagedOwnerFilter(3);
  try {
    await deps.db.query(
      `UPDATE mn_runs
          SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('qualityReport', $2::jsonb)
        WHERE id = $1 ${owner.sql}`,
      [runId, JSON.stringify(report), ...owner.args],
    );
  } catch (e) {
    console.warn('[stagedRunner] metadata.qualityReport 写入失败:', (e as Error).message);
  }
}

export async function runStagedMode(baseDeps: MeetingNotesDeps, ctx: StagedContext): Promise<StagedRunResult> {
  // MN_STAGED_LLM：staged 全部 LLM 调用改走指定 provider（如 claude-cli，可稳定命中 prompt cache）
  const stagedProvider = stagedLlmProviderFromEnv();
  const deps: MeetingNotesDeps = stagedProvider ? { ...baseDeps, llm: withProviderOverride(baseDeps.llm, stagedProvider) } : baseDeps;
  // ── Stage 0 ──────────────────────────────────────────────
  await ctx.writeStep('ingest', 0.1, 'staged · Stage 0 准备上下文');
  const { asset, roster, stage0 } = await prepareStagedInput(deps, ctx.meetingId);
  assertMeetingWorkspace(asset.workspace_id);
  const sourceHash = createHash('sha256').update(asset.content).digest('hex');

  await mergeStagedMetadata(deps, ctx.runId, {
    stage0: {
      ...stage0.stats,
      people: stage0.people.length,
      entities: stage0.entities.length,
      speakers: stage0.speakers.map((s) => ({
        key: s.key, label: s.label, personId: s.personId, ref: s.personRef,
        tier: s.matchTier, pct: s.speakingPct, durationSec: s.durationSec,
      })),
    },
  });
  await ctx.writeStep(
    'segment',
    1.0,
    `staged · Stage 0 完成：${stage0.stats.turnCount} 条发言 / ${stage0.stats.segmentCount} 段 / ` +
      `${stage0.people.length} 人 / ${stage0.entities.length} 个主体`,
  );

  // ── Stage 1 骨架抽取 ─────────────────────────────────────
  await ctx.writeStep('dispatch', 0.1, `staged · Stage 1 骨架抽取（${stage0.segments.length} 段）`);
  const checkpoint = stageCheckpoint(deps.db, asset.workspace_id || null, ctx.runId,
    JSON.stringify([sourceHash, stagedProvider, stage0.speakers, stage0.people, stage0.entities]));
  const stage1 = await runStage1(deps, { checkpoint, title: String(asset.title ?? ''), stage0 });
  if (stage1.stats.segments > 0 && stage1.stats.failedSegments === stage1.stats.segments) {
    await mergeStagedMetadata(deps, ctx.runId, { stage1: { ...stage1.stats, errors: stage1.errors.slice(0, 10) } });
    throw new Error(`staged: Stage 1 全部 ${stage1.stats.segments} 段失败：${stage1.errors[0] ?? ''}`);
  }
  // 模型调用失败（限流 / 超时）导致缺段：结果不完整，不落库，保留上次结果，等重跑。
  // 输出格式坏导致的缺段仍按原样继续（重跑多半还是坏）。
  if (stage1.stats.callFailedSegments > 0) {
    await mergeStagedMetadata(deps, ctx.runId, { stage1: { ...stage1.stats, errors: stage1.errors.slice(0, 10) } });
    throw new Error(`staged: Stage 1 有 ${stage1.stats.callFailedSegments} 段模型调用失败，本次不落库、保留上次结果：${stage1.errors[0] ?? ''}`);
  }
  await ctx.writeStep('dispatch', 1.0, `staged · Stage 1 完成：${stage1.stats.nodes} 个节点 / ${stage1.stats.relations} 条关系`);

  // ── Stage 4 校验（落库前）────────────────────────────────
  await ctx.writeStep('dec', 0.05, 'staged · Stage 4 校验骨架证据');
  const stage4 = await runStage4(deps, {
    skeleton: stage1.skeleton,
    stage0,
    retry: process.env.MN_STAGED_STAGE4_RETRY !== '0',
  });
  await writeQualityReport(deps, ctx.runId, stage4.report);
  await mergeStagedMetadata(deps, ctx.runId, {
    stage4: {
      quoteHitRate: stage4.report.quotes.hitRate,
      relationFillRate: stage4.report.relations.fillRate,
      droppedNodes: stage4.report.dropped.nodes,
      droppedFields: stage4.report.dropped.fields,
      droppedRelations: stage4.report.dropped.relations,
      retryCalls: stage4.report.retry.calls,
    },
  });
  const q = stage4.report.quotes;
  await ctx.writeStep(
    'dec',
    0.1,
    `staged · Stage 4 完成：引文命中 ${q.matched}/${q.checked}，丢弃节点 ${stage4.report.dropped.nodes} / ` +
      `字段 ${stage4.report.dropped.fields} / 关系 ${stage4.report.dropped.relations}`,
  );

  // ── 纪要对账（G6.2）：同一场会另有会后纪要时，补漏 + 标矛盾 ──────
  const explicitOnly = !!ctx.onlyCurrentMeeting || exchangeTarget() === 'volcano-beijing';
  if (explicitOnly) {
    await mergeStagedMetadata(deps, ctx.runId, { summaryReconcile: { skipped: 'explicit-meeting-only' } });
  } else if (summaryReconcileEnabled()) {
    try {
      const summary = await findSummarySibling(deps.db, ctx.meetingId, stage0.stats.chars);
      if (summary) {
        await ctx.writeStep('dec', 0.12, `staged · 纪要对账：${summary.title.slice(0, 40)}`);
        const rec = await withMeetingSources([summary.id], () => reconcileSummary(deps, {
          title: String(asset.title ?? ''), skeleton: stage4.skeleton, summary: summary.content,
        }));
        const applied = rec.error ? null : applySummaryReconcile(stage4.skeleton, rec);
        await mergeStagedMetadata(deps, ctx.runId, {
          summaryReconcile: {
            summaryMeetingId: summary.id,
            promptVersion: rec.promptVersion,
            covered: rec.covered.length,
            added: applied?.added ?? null,
            newAgendaItems: applied?.newAgendaItems ?? 0,
            conflicts: applied?.conflicts ?? 0,
            issues: rec.issues.slice(0, 20),
            error: rec.error,
          },
        });
      }
    } catch (e) {
      // 纪要对账失败不影响本次 run，只记在 metadata
      await mergeStagedMetadata(deps, ctx.runId, { summaryReconcile: { error: (e as Error).message } });
    }
  }

  // ── Stage 1.5 身份解析 + 落库 ────────────────────────────
  await ctx.writeStep('dec', 0.15, 'staged · Stage 1.5 身份解析 + 落库');
  const resolved = resolveIdentities(stage4.skeleton, { stage0, roster });
  const persisted = await persistStagedSkeleton(deps, {
    meetingId: ctx.meetingId,
    workspaceId: asset.workspace_id ? String(asset.workspace_id) : null,
    runId: ctx.runId,
    promptVersion: stage1.promptVersion,
    resolved,
    roster,
  });
  let mandateCount: number | null = null;
  if (asset.workspace_id && ctx.runId) {
    const identity = { workspace: String(asset.workspace_id), meeting: ctx.meetingId };
    try {
      const snapshot = snapshotMandates(identity, stage0, stage1.mandates, stage4.skeleton, persisted.ids);
      const versions = snapshotActions({ ...identity, runId: ctx.runId }, resolved.skeleton, persisted.ids);
      if (await storeMandates(deps.db, identity, ctx.runId, snapshot, versions)) mandateCount = snapshot.items.length;
    } catch {
      // A missing snapshot is measured separately from a completed extraction with no evidence.
      mandateCount = null;
    }
  }
  await mergeStagedMetadata(deps, ctx.runId, {
    stage1: {
      mandateCount,
      promptVersion: stage1.promptVersion,
      ...stage1.stats,
      issues: stage1.issues.slice(0, 20),
      errors: stage1.errors.slice(0, 10),
    },
    stage15: {
      ...resolved.stats,
      unresolvedPeople: resolved.unresolvedPeople.slice(0, 30),
      nodes: persisted.nodes,
      retracted: persisted.retracted,
      relations: persisted.relations,
      unresolved: persisted.unresolved,
    },
  });
  await ctx.writeStep(
    'dec',
    1.0,
    `staged · Stage 1.5 完成：人物 ${resolved.stats.peopleResolved} 已解析 / ${resolved.stats.peopleUnresolved} 待复核，` +
      `关系 ${persisted.relations.written} 条`,
  );

  // ── Stage 2 ∥ Stage 3：都只依赖 Stage 1.5（ADR §7.1）────────────
  let stage2: Stage2Result | null = null;
  const replayedMeetings: string[] = [];
  const runStage2Block = async (): Promise<void> => {
    if (explicitOnly) {
      return mergeStagedMetadata(deps, ctx.runId, { stage2: { skipped: 'explicit-meeting-only' } });
    }
    if (process.env.MN_STAGED_STAGE2 !== '0') {
      await ctx.writeStep('synth', 0.1, 'staged · Stage 2 召回历史候选');
      let lockKey = `meeting:${ctx.meetingId}`;
      let priority = Number.POSITIVE_INFINITY;
      try {
        const cur = await deps.db.query(
          `SELECT meeting_date, workspace_id FROM v_mn_meeting WHERE id = $1::text`,
          [ctx.meetingId],
        );
        const row = cur.rows?.[0];
        if (row?.workspace_id) lockKey = String(row.workspace_id);
        const t = row?.meeting_date ? new Date(row.meeting_date).getTime() : NaN;
        if (Number.isFinite(t)) priority = t;
      } catch (e) {
        console.warn('[stagedRunner] Stage 2 读取会议日期失败:', (e as Error).message);
      }
      let recallStats: unknown = null;
      try {
        await stage2WorkspaceLock.run(lockKey, priority, async () => {
          const recall = await recallCandidates(deps, { meetingId: ctx.meetingId, resolved, stage0 });
          recallStats = { skipped: recall.skipped, pool: recall.stats.pool, selected: recall.stats.selected, errors: recall.stats.errors.slice(0, 10) };
          const s2 = await runStage2(deps, {
            meetingId: ctx.meetingId,
            stage0,
            resolved,
            persistedIds: persisted.ids,
            recall,
            runId: ctx.runId,
            title: String(asset.title ?? ''),
          });
          stage2 = s2;
          let versions: string[] | undefined;
          let versionCaptureFailed: boolean | undefined;
          if (!s2.skipped && !s2.errors.length && s2.stats.active > 0) {
            try {
              versions = await captureRelationVersions(deps.db, String(asset.workspace_id ?? ''), ctx.meetingId, ctx.runId);
            } catch {
              // Preserve the completed alignment, but never treat a failed capture as proof.
              versionCaptureFailed = true;
            }
          }
          // 补导入较早的会议：对候选有交集的更晚会议重放 Stage 2（仍在锁内）
          let replay: ReplaySummary | null = null;
          if (!s2.skipped && s2.errors.length === 0) {
            try {
              replay = await replayAfterBackfill(deps, { anchor: recall.anchor, runId: ctx.runId });
            } catch (e) {
              replay = { targets: 0, replayed: [], truncated: false, error: (e as Error).message };
            }
          }
          for (const r of replay?.replayed ?? []) if (!r.error && r.meetingId) replayedMeetings.push(r.meetingId);
          await mergeStagedMetadata(deps, ctx.runId, {
            stage2: {
              promptVersion: s2.promptVersion,
              logic: s2.logic,
              versions,
              versionCaptureFailed,
              skipped: s2.skipped,
              ...s2.stats,
              written: s2.written,
              issues: s2.issues.slice(0, 20),
              errors: s2.errors.slice(0, 10),
              recall: recallStats,
              replay,
            },
          });
          const memoryNote = !explicitOnly && !s2.skipped && !s2.errors.length &&
            recall.anchor.workspaceId === asset.workspace_id
            ? await shadowNote(deps.db, recall.anchor.workspaceId, ctx.meetingId,
                recall.candidates.filter(c => c.nodeType === 'mn.commitment').map(c => c.id))
            : '';
          await ctx.writeStep(
            'synth',
            1.0,
            s2.skipped
              ? `staged · Stage 2 跳过：${s2.skipped}`
              : `staged · Stage 2 完成：候选 ${s2.stats.candidates} 条，关系 ${s2.stats.edges} 条（待确认 ${s2.stats.proposed}）` +
                (replay && replay.replayed.length > 0 ? `，重放 ${replay.replayed.length} 场后续会议` : '') + memoryNote,
          );
        });
      } catch (e) {
        console.warn('[stagedRunner] Stage 2 失败（不影响本次 run）:', (e as Error).message);
        await mergeStagedMetadata(deps, ctx.runId, { stage2: { error: (e as Error).message, recall: recallStats } });
        stage2 = null;
      }
    }
  };

  let stage3: Stage3Result | null = null;
  const runStage3Block = async (): Promise<void> => {
    if (process.env.MN_STAGED_STAGE3 === '0') return;
    const branches = stage3BranchesFromEnv();
    const warmup = stage3WarmupFromEnv();
    await ctx.writeStep('axes', 0.1, `staged · Stage 3 解读层（${warmup ? `预热 1 路后并行 ${branches - 1} 路` : `${branches} 路并行`}）`);
    try {
      const s3 = await runStage3(deps, {
        checkpoint,
        meetingId: ctx.meetingId,
        workspaceId: asset.workspace_id ? String(asset.workspace_id) : null,
        runId: ctx.runId,
        title: String(asset.title ?? ''),
        stage0,
        resolved,
        persistedIds: persisted.ids,
        roster,
        branches,
        warmup,
        warmupDelayMs: stage3WarmupDelayFromEnv(),
        personaByAxis: ctx.personaByAxis,
        decorators: splitDecorators(ctx.strategySpec ?? null),
      });
      stage3 = s3;
      // Unrelated model branches may fail independently. Never sign a partial
      // fact batch, a failed write, or a run with unaccounted errors.
      const completeFacts =
        s3.stats.okBranches.includes('knowledge') &&
        s3.persisted?.errors.length === 0 &&
        s3.persisted.items.facts === s3.output.facts.length &&
        s3.errors.length === s3.stats.failedGroups;
      const identity = {
        workspace: String(asset.workspace_id ?? ''), meeting: ctx.meetingId,
        runId: ctx.runId, promptVersion: s3.promptVersion,
      };
      await mergeStagedMetadata(deps, ctx.runId, {
        stage3: {
          promptVersion: s3.promptVersion,
          ...(completeFacts ? {
            ...captureFactWork(identity, stage0, s3.output.facts),
            factSpans: captureFactSpans(identity, asset.content, s3.output.facts),
          } : {}),
          ...s3.stats,
          persisted: s3.persisted ? { items: s3.persisted.items, retracted: s3.persisted.retracted, relations: s3.persisted.relations } : null,
          issues: s3.issues.slice(0, 20),
          errors: s3.errors.slice(0, 10),
        },
      });
      await ctx.writeStep(
        'axes',
        1.0,
        `staged · Stage 3 完成：${s3.stats.groups - s3.stats.failedGroups}/${s3.stats.groups} 路成功，关系 ${s3.stats.relations} 条`,
      );
    } catch (e) {
      console.warn('[stagedRunner] Stage 3 失败（不影响本次 run）:', (e as Error).message);
      await mergeStagedMetadata(deps, ctx.runId, { stage3: { error: (e as Error).message } });
      stage3 = null;
    }
  };

  await Promise.all([runStage2Block(), runStage3Block()]);

  // ── Stage 5 渲染：analysis / sourceEntry / wiki 主体页（模板）+ tldr / SCQA / 决议叙述（1 次调用）──
  let stage5: Stage5Result | null = null;
  if (process.env.MN_STAGED_STAGE5 !== '0') {
    await ctx.writeStep('render', 0.1, 'staged · Stage 5 渲染');
    try {
      const s5 = await stage5Mod.runStage5(deps, {
        meetingId: ctx.meetingId,
        runId: ctx.runId,
        title: String(asset.title ?? ''),
        stage0,
        resolved,
        stage3: stage3 as Stage3Result | null,
        roster,
        wikiRoot: ctx.wikiRoot ?? null,
        expectedPage: { sourceHash, version: asset.page_version },
        assetMetadata: asset.metadata, source: asset.content, workspaceId: asset.workspace_id,
      });
      stage5 = s5;
      const overflow = s5.stats.analysis === 'written' && mandateCount !== null
        ? captureOverflow(
            { workspace: String(asset.workspace_id ?? ''), meeting: ctx.meetingId, runId: ctx.runId },
            resolved.skeleton.commitments, persisted.ids, s5.analysis.summary.actionItems,
          )
        : undefined;
      await mergeStagedMetadata(deps, ctx.runId, {
        stage5: { promptVersion: s5.promptVersion, ...s5.stats, ...(overflow && { overflow }), errors: s5.errors.slice(0, 10) },
      });
      await ctx.writeStep(
        'render',
        1.0,
        `staged · Stage 5 完成：analysis ${s5.stats.analysis}，叙述 ${s5.stats.narrative}` +
          (s5.stats.entityPages ? `，wiki 主体页 ${s5.stats.entityPages.created + s5.stats.entityPages.updated} 个` : ''),
      );
    } catch (e) {
      console.warn('[stagedRunner] Stage 5 失败（不影响本次 run）:', (e as Error).message);
      await mergeStagedMetadata(deps, ctx.runId, { stage5: { error: (e as Error).message } });
      stage5 = null;
    }
  }

  const wsId = asset.workspace_id ? String(asset.workspace_id) : null;
  if (wsId) await observeIdentitySource(deps.db, wsId, ctx.meetingId, asset.content);
  const qualityGate = await checkMeetingQuality(deps.db, { runId: ctx.runId, meetingId: ctx.meetingId, workspaceId: wsId,
    sourceHash, source: asset.content, stage0, stage3, writeStatus: process.env.MN_STAGED_STAGE5 === '0' ? 'disabled' : stage5?.stats.analysis ?? 'failed' });
  if (!await persistQualityGate(deps.db, qualityGate)) throw new Error('staged：本次会议运行的质检回执未写入');
  await ctx.writeStep('render', 1, `staged · 产出质检 ${qualityGate.level} · ${gateSummaryLine(qualityGate)}`);

  // ── relation.changed & meeting.analyzed：经 outbox 投递 ──
  const s3Edges = (stage3 as Stage3Result | null)?.persisted?.relations?.written ?? 0;
  await emitRelationChanged(deps, {
    workspaceId: wsId,
    meetingIds: [ctx.meetingId, ...replayedMeetings],
    cause: stage2 ? 'stage2' : s3Edges > 0 ? 'stage3' : 'stage15',
  });
  await emitMeetingAnalyzed(deps, {
    workspaceId: wsId,
    meetingId: ctx.meetingId,
    runId: ctx.runId,
    mode: 'staged',
  });

  await recordPromptCacheUsage(deps, ctx.runId);

  return { stage0, stage1, stage4, persisted, stage2, stage3, stage5, qualityGate };
}

/** 把本 run 的前缀缓存命中量写进 metadata.staged.promptCache（provider 不报告时为 0）；失败不影响 run */
async function recordPromptCacheUsage(deps: MeetingNotesDeps, runId: string): Promise<void> {
  try {
    const { llmUsageStorage } = await import('../../adapters/pipeline.js');
    const c = llmUsageStorage.getStore();
    if (!c) return;
    await mergeStagedMetadata(deps, runId, {
      promptCache: { cacheReadTokens: c.cacheRead ?? 0, cacheWriteTokens: c.cacheWrite ?? 0, inputTokens: c.input },
    });
  } catch (e) {
    console.warn('[stagedRunner] promptCache 用量记录失败:', (e as Error).message);
  }
}
